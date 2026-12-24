'use strict';
// Software bills of materials (input `sbom`): one per project, written next to its packages and
// listed in SHA256SUMS. Made with Syft at a pinned version; the download is checked against the
// SHA-256 that release published, and a syft on PATH is used only when it is that same version.
//
// A project's SBOM lists what its own ecosystem's catalogers find in its folder: the lockfiles and
// manifests, plus what the build left there (.NET's *.deps.json, the jars in target/). Projects
// nested in the folder, the output folder, VCS folders, node_modules and virtual environments are
// left out. A container image project is scanned as the image it built.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const fsx = require('./util/fsx');
const { extractFile } = require('./util/archive');
const { BY_ID } = require('./ecosystems');

const SYFT_VERSION = '1.58.0';
// SHA-256 of the release archives, from syft_1.58.0_checksums.txt of that release.
const SYFT_SHA256 = {
  'darwin_amd64.tar.gz': '2c9a9b71cc4437e3cf32a4f1ff05867cb4afc8a8f7fa93ee1dc4dcd6de632cc4',
  'darwin_arm64.tar.gz': '24818be31c9473ad791e80802412e0942da8a2747facb53432b0c3053a699053',
  'linux_amd64.tar.gz': '8bf6b1b9f1cd0b9eaca595f8f4b45f5d2815850a5b0f78d31fac0023772d24e8',
  'linux_arm64.tar.gz': '3d9c44f7ce58599d3bd81461dfec1db79d0df5590485376831b079896448b1e2',
  'windows_amd64.zip': 'ded1dc54ffa38b527ec49d075ae3725ed1b772582c0388a848cfdaebbae73d5f',
  'windows_arm64.zip': '3e22ca65ced65243dcad2002f8e2b80b705aa8666c80d22fde418c83fe179254',
};
const DOWNLOADS = 'https://github.com/anchore/syft/releases/download';

const FORMATS = {
  spdx: { output: 'spdx-json', ext: 'spdx.json' },
  cyclonedx: { output: 'cyclonedx-json', ext: 'cdx.json' },
};

// The Syft catalogers of each ecosystem (by tag). Ecosystems not listed get all of the defaults
// for a folder except the GitHub Actions ones, which would list the workflows' actions.
const CATALOGERS = {
  node: 'javascript',
  python: 'python',
  maven: 'java',
  gradle: 'java',
  sbt: 'java',
  go: 'go',
  rust: 'rust',
  dotnet: 'dotnet',
  ruby: 'ruby',
  php: 'php',
  dart: 'dart',
  elixir: 'elixir',
  swift: 'swift',
};
const ALWAYS_EXCLUDED = ['**/.git/**', '**/node_modules/**', '**/.venv/**', '**/venv/**', '**/.tox/**', '**/.nox/**'];

/** The `sbom` input: [] when off, else the formats to write ('spdx', 'cyclonedx'). */
function parseFormats(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v || ['false', 'no', '0', 'off', 'none'].includes(v)) return [];
  if (['true', 'yes', '1', 'on'].includes(v)) return ['spdx'];
  const alias = { 'spdx-json': 'spdx', 'cyclonedx-json': 'cyclonedx', cdx: 'cyclonedx' };
  const list = [...new Set(v.split(/[\s,]+/).filter(Boolean).map((f) => alias[f] || f))];
  const bad = list.filter((f) => !FORMATS[f]);
  if (bad.length) throw new Error(`sbom must be true, false, spdx, cyclonedx or both (got '${value}')`);
  return list;
}

/** The release archive for this platform, or null when none is pinned. */
function asset(platform = process.platform, arch = process.arch) {
  const o = { linux: 'linux', darwin: 'darwin', win32: 'windows' }[platform];
  const a = { x64: 'amd64', arm64: 'arm64' }[arch];
  const key = o && a ? `${o}_${a}.${platform === 'win32' ? 'zip' : 'tar.gz'}` : '';
  if (!SYFT_SHA256[key]) return null;
  return { file: `syft_${SYFT_VERSION}_${key}`, sha256: SYFT_SHA256[key], exe: platform === 'win32' ? 'syft.exe' : 'syft', dir: `${o}_${a}` };
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The version a syft binary reports, or null. */
function versionOf(exe) {
  const r = spawnSync(exe, ['version'], { encoding: 'utf8', timeout: 30000, env: { ...process.env, SYFT_CHECK_FOR_APP_UPDATE: 'false' } });
  const m = r.status === 0 && (r.stdout || '').match(/^Version:\s*v?(\S+)/m);
  return m ? m[1] : null;
}

/** Download `url` to `dest`: curl when there is one (it follows the runner's proxy settings), else fetch. */
async function download(url, dest, which) {
  const curl = which('curl');
  if (curl) {
    const r = spawnSync(curl, ['-fsSL', '--retry', '3', '--retry-delay', '2', '--proto', '=https', '--tlsv1.2', '-o', dest, url], { stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.status !== 0) throw new Error(`could not download ${url} (curl: ${r.error ? r.error.message : `exit code ${r.status}`})`);
    return;
  }
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`could not download ${url} (HTTP ${res.status})`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

/**
 * The path of a syft binary of the pinned version: one on PATH, one an earlier run unpacked into
 * the tool cache, or a fresh download. `opts` is for tests: environ, which, download, pins,
 * platform, arch, log.
 */
async function ensureSyft(opts = {}) {
  const environ = opts.environ || process.env;
  const which = opts.which || (() => null);
  const log = opts.log || (() => {});
  const onPath = which('syft');
  if (onPath && versionOf(onPath) === SYFT_VERSION) return onPath;

  const a = asset(opts.platform, opts.arch);
  if (!a) throw new Error(`no Syft ${SYFT_VERSION} download is pinned for ${opts.platform || process.platform}/${opts.arch || process.arch}; put syft ${SYFT_VERSION} on PATH`);
  const pinned = (opts.pins || SYFT_SHA256)[a.file.slice(`syft_${SYFT_VERSION}_`.length)] || a.sha256;
  const dir = path.join((environ.RUNNER_TOOL_CACHE || '').trim() || os.tmpdir(), 'upb-syft', SYFT_VERSION, a.dir);
  const exe = path.join(dir, a.exe);
  const stamp = `${exe}.sha256`;
  // a binary unpacked by an earlier run, unchanged since
  if (fsx.isFile(exe) && fsx.isFile(stamp) && fs.readFileSync(stamp, 'utf8').trim() === sha256(exe)) return exe;

  fsx.mkdirp(dir);
  const archive = path.join(dir, a.file);
  const url = `${DOWNLOADS}/v${SYFT_VERSION}/${a.file}`;
  log(`Downloading Syft ${SYFT_VERSION}: ${url}`);
  await (opts.download || ((u, d) => download(u, d, which)))(url, archive);
  const got = sha256(archive);
  if (got !== pinned) {
    fs.rmSync(archive, { force: true });
    throw new Error(`${a.file} does not match its pinned SHA-256 (expected ${pinned}, got ${got})`);
  }
  extractFile(archive, a.exe, exe);
  fs.chmodSync(exe, 0o755);
  fs.writeFileSync(stamp, `${sha256(exe)}\n`);
  fs.rmSync(archive, { force: true });
  return exe;
}

let pending = null;
/** ensureSyft once per run; later projects reuse the result (or the error). */
function syftOnce(opts) {
  if (!pending) pending = ensureSyft(opts);
  return pending;
}

const safe = (s) => String(s).replace(/^@/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
const rel = (from, to) => fsx.toPosix(path.relative(from, to));

/**
 * The syft arguments for one project (without the binary): the source, the names and the outputs.
 * `others` are the folders of the other projects being built; `files` maps each format to its file.
 */
function scanArgs(p, { version, outputDir, others = [], images = [], engine = 'docker', files }) {
  const args = ['scan'];
  if (p.ecosystem === 'docker' && images.length) args.push(`${engine}:${images[0]}`);
  else {
    // relative, so that a Windows drive letter never looks like a source scheme (syft runs in p.dir)
    args.push('dir:.');
    const skip = [...others.filter((d) => d !== p.dir && fsx.isInside(d, p.dir)), outputDir].filter((d) => d && d !== p.dir && fsx.isInside(d, p.dir));
    const excludes = [...ALWAYS_EXCLUDED, ...[...new Set(skip)].sort().map((d) => `./${rel(p.dir, d)}/**`)];
    for (const e of excludes) args.push('--exclude', e);
    args.push('--select-catalogers', CATALOGERS[p.ecosystem] || '-github-actions');
  }
  args.push('--source-name', p.name);
  if (version) args.push('--source-version', version);
  for (const [format, file] of Object.entries(files)) args.push('-o', `${FORMATS[format].output}=${file}`);
  args.push('-q');
  return args;
}

/** Files for each format in `outDir`, named after the package; another project's name gets the path added. */
function fileNames(p, version, formats, outDir) {
  const base = `${safe(p.name)}${version ? `-${safe(version)}` : ''}`;
  const pick = (stem) => Object.fromEntries(formats.map((f) => [f, path.join(outDir, `${stem}.${FORMATS[f].ext}`)]));
  let files = pick(base);
  if (Object.values(files).some((f) => fsx.exists(f))) files = pick(`${base}-${safe(p.path === '.' ? 'root' : p.path)}`);
  return files;
}

/** The version the package got: the `version` input where the ecosystem stamps it, else the manifest's. */
const packageVersion = (p, inputVersion) => ((BY_ID[p.ecosystem] || {}).stampsVersion ? inputVersion || p.version : p.version || inputVersion) || '';

/**
 * Write the SBOMs of a project that built (b is its build context) and return their paths.
 * `others`: the folders of the other projects in this run.
 */
async function writeSbom(p, b, { formats, others }) {
  const syft = await syftOnce({ environ: process.env, which: (t) => b.which(t), log: (m) => b.log.info(m) });
  const version = packageVersion(p, b.version);
  const files = fileNames(p, version, formats, b.outDir);
  const images = (b.state && b.state.images) || [];
  const engine = b.has('docker') ? 'docker' : 'podman';
  b.run([syft, ...scanArgs(p, { version, outputDir: b.outRoot, others, images, engine, files })], { env: { SYFT_CHECK_FOR_APP_UPDATE: 'false' } });
  const missing = Object.values(files).filter((f) => !fsx.isFile(f));
  if (missing.length) throw new Error(`syft wrote no ${missing.map((f) => path.basename(f)).join(', ')}`);
  return Object.values(files);
}

module.exports = { parseFormats, asset, ensureSyft, scanArgs, fileNames, packageVersion, writeSbom, SYFT_VERSION, SYFT_SHA256, FORMATS, CATALOGERS, _reset: () => (pending = null) };
