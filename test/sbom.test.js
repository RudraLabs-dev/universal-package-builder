'use strict';
// SBOMs (input `sbom`): the pinned Syft download and its checks, the scan of each project, and the
// files the build adds. The download and syft itself are stand-ins: nothing leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const P = require('./helpers/packages');
const { extractFile } = require('../src/util/archive');
const sbom = require('../src/sbom');

const V = sbom.SYFT_VERSION;
const Vre = V.replace(/\./g, '\\.');

const ROOT = path.join(__dirname, '..');
const posix = process.platform !== 'win32';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upb-sbom-'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('sbom: the input', () => {
  for (const off of ['', 'false', 'FALSE', 'no', 'off', '0', 'none', undefined]) assert.deepEqual(sbom.parseFormats(off), [], String(off));
  for (const on of ['true', 'yes', 'on', '1', 'spdx', 'SPDX', 'spdx-json']) assert.deepEqual(sbom.parseFormats(on), ['spdx'], on);
  assert.deepEqual(sbom.parseFormats('cyclonedx'), ['cyclonedx']);
  assert.deepEqual(sbom.parseFormats('cdx'), ['cyclonedx']);
  assert.deepEqual(sbom.parseFormats('spdx, cyclonedx'), ['spdx', 'cyclonedx']);
  assert.deepEqual(sbom.parseFormats('cyclonedx\nspdx\ncyclonedx'), ['cyclonedx', 'spdx']);
  assert.throws(() => sbom.parseFormats('xml'), /sbom must be true, false, spdx, cyclonedx or both \(got 'xml'\)/);
});

test('sbom: a pinned archive for each supported platform', () => {
  assert.deepEqual(sbom.asset('linux', 'x64'), { file: `syft_${V}_linux_amd64.tar.gz`, sha256: sbom.SYFT_SHA256['linux_amd64.tar.gz'], exe: 'syft', dir: 'linux_amd64' });
  assert.equal(sbom.asset('linux', 'arm64').file, `syft_${V}_linux_arm64.tar.gz`);
  assert.equal(sbom.asset('darwin', 'arm64').file, `syft_${V}_darwin_arm64.tar.gz`);
  assert.equal(sbom.asset('darwin', 'x64').file, `syft_${V}_darwin_amd64.tar.gz`);
  assert.deepEqual(sbom.asset('win32', 'x64'), { file: `syft_${V}_windows_amd64.zip`, sha256: sbom.SYFT_SHA256['windows_amd64.zip'], exe: 'syft.exe', dir: 'windows_amd64' });
  assert.deepEqual(sbom.asset('win32', 'arm64'), { file: `syft_${V}_windows_arm64.zip`, sha256: sbom.SYFT_SHA256['windows_arm64.zip'], exe: 'syft.exe', dir: 'windows_arm64' });
  assert.equal(sbom.asset('win32', 'ia32'), null);
  assert.equal(sbom.asset('linux', 'ppc64'), null);
  assert.equal(sbom.asset('freebsd', 'x64'), null);
  for (const h of Object.values(sbom.SYFT_SHA256)) assert.match(h, /^[0-9a-f]{64}$/);
});

test('archive: extractFile takes one file out of a .tar.gz or a .zip', () => {
  const dir = tmp();
  const body = Buffer.from('#!/bin/sh\necho syft\n');
  fs.writeFileSync(path.join(dir, 'a.tar.gz'), P.tgz({ 'LICENSE': 'MIT', syft: body, 'README.md': 'hi' }));
  fs.writeFileSync(path.join(dir, 'a.zip'), P.zip({ 'LICENSE': 'MIT', 'syft.exe': body }));
  extractFile(path.join(dir, 'a.tar.gz'), 'syft', path.join(dir, 'from-tar'));
  extractFile(path.join(dir, 'a.zip'), 'syft.exe', path.join(dir, 'from-zip'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'from-tar')), body);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'from-zip')), body);
  assert.throws(() => extractFile(path.join(dir, 'a.tar.gz'), 'nope', path.join(dir, 'x')), /tar: nope not found/);
  assert.throws(() => extractFile(path.join(dir, 'a.zip'), 'nope', path.join(dir, 'x')), /zip: nope not found/);
  fs.writeFileSync(path.join(dir, 'plain'), 'not an archive');
  assert.throws(() => extractFile(path.join(dir, 'plain'), 'syft', path.join(dir, 'x')), /neither a \.tar\.gz nor a \.zip/);
});

test('sbom: Syft is downloaded once, checked against the pinned SHA-256, and reused', async () => {
  const cache = tmp();
  const binary = Buffer.from('fake syft binary');
  const archive = P.tgz({ syft: binary, LICENSE: 'Apache-2.0' });
  const urls = [];
  const opts = (over = {}) => ({
    environ: { RUNNER_TOOL_CACHE: cache },
    which: () => null,
    platform: 'linux',
    arch: 'x64',
    pins: { 'linux_amd64.tar.gz': sha(archive) },
    download: async (url, dest) => {
      urls.push(url);
      fs.writeFileSync(dest, archive);
    },
    ...over,
  });

  const exe = await sbom.ensureSyft(opts());
  assert.equal(exe, path.join(cache, 'upb-syft', V, 'linux_amd64', 'syft'));
  assert.deepEqual(fs.readFileSync(exe), binary);
  assert.deepEqual(urls, [`https://github.com/anchore/syft/releases/download/v${V}/syft_${V}_linux_amd64.tar.gz`]);
  assert.ok(!fs.existsSync(path.join(path.dirname(exe), `syft_${V}_linux_amd64.tar.gz`)), 'the archive is removed');
  if (posix) assert.ok(fs.statSync(exe).mode & 0o100, 'executable');

  // the next run finds it in the tool cache
  assert.equal(await sbom.ensureSyft(opts()), exe);
  assert.equal(urls.length, 1);
  // a binary changed since it was unpacked is replaced
  fs.writeFileSync(exe, 'tampered');
  assert.equal(await sbom.ensureSyft(opts()), exe);
  assert.equal(urls.length, 2);
  assert.deepEqual(fs.readFileSync(exe), binary);

  // a download that does not match the pin is refused and removed
  const other = tmp();
  await assert.rejects(
    sbom.ensureSyft(opts({ environ: { RUNNER_TOOL_CACHE: other }, pins: { 'linux_amd64.tar.gz': 'f'.repeat(64) } })),
    new RegExp(`syft_${Vre}_linux_amd64\\.tar\\.gz does not match its pinned SHA-256 \\(expected f{64}, got ${sha(archive)}\\)`),
  );
  assert.deepEqual(fs.readdirSync(path.join(other, 'upb-syft', V, 'linux_amd64')), []);
  // the real pins guard the real archives
  await assert.rejects(sbom.ensureSyft(opts({ environ: { RUNNER_TOOL_CACHE: tmp() }, pins: undefined })), new RegExp(`does not match its pinned SHA-256 \\(expected ${sbom.SYFT_SHA256['linux_amd64.tar.gz']}`));

  // Windows: the .zip and syft.exe
  const zipped = P.zip({ 'syft.exe': binary });
  const win = await sbom.ensureSyft(opts({ platform: 'win32', pins: { 'windows_amd64.zip': sha(zipped) }, download: async (url, dest) => fs.writeFileSync(dest, zipped) }));
  assert.equal(path.basename(win), 'syft.exe');
  assert.deepEqual(fs.readFileSync(win), binary);

  await assert.rejects(sbom.ensureSyft(opts({ arch: 'ppc64' })), new RegExp(`no Syft ${Vre} download is pinned for linux/ppc64; put syft ${Vre} on PATH`));
});

test('sbom: a syft on PATH is used only when it is the pinned version', { skip: !posix && 'stand-in scripts need a POSIX shell' }, async () => {
  const bin = tmp();
  const fake = (version) => {
    write(path.join(bin, 'syft'), `#!/bin/sh\necho "Application: syft"\necho "Version: ${version}"\n`);
    fs.chmodSync(path.join(bin, 'syft'), 0o755);
  };
  const archive = P.tgz({ syft: 'downloaded' });
  let downloads = 0;
  const opts = {
    environ: { RUNNER_TOOL_CACHE: tmp() },
    which: (t) => (t === 'syft' ? path.join(bin, 'syft') : null),
    platform: 'linux',
    arch: 'x64',
    pins: { 'linux_amd64.tar.gz': sha(archive) },
    download: async (url, dest) => {
      downloads++;
      fs.writeFileSync(dest, archive);
    },
  };
  fake(V);
  assert.equal(await sbom.ensureSyft(opts), path.join(bin, 'syft'));
  assert.equal(downloads, 0);
  fake('1.40.0');
  assert.notEqual(await sbom.ensureSyft(opts), path.join(bin, 'syft'));
  assert.equal(downloads, 1);
});

test('sbom: what each project is scanned with', () => {
  const root = path.join(os.tmpdir(), 'repo');
  const p = (ecosystem, rel, name = 'demo') => ({ id: `${ecosystem}:${rel}`, ecosystem, path: rel, dir: rel === '.' ? root : path.join(root, ...rel.split('/')), name });
  const files = { spdx: '/out/demo-1.0.0.spdx.json' };
  const others = [root, path.join(root, 'web'), path.join(root, 'tools', 'cli'), path.join(os.tmpdir(), 'elsewhere')];

  const args = sbom.scanArgs(p('python', '.'), { version: '1.0.0', outputDir: path.join(root, '_packages'), others, files });
  const excludes = args.flatMap((a, i) => (args[i - 1] === '--exclude' ? [a] : []));
  assert.equal(args[0], 'scan');
  assert.equal(args[1], 'dir:.');
  // nested projects and the output folder are left out; other folders and the project itself are not
  assert.deepEqual(excludes, ['**/.git/**', '**/node_modules/**', '**/.venv/**', '**/venv/**', '**/.tox/**', '**/.nox/**', './_packages/**', './tools/cli/**', './web/**']);
  const opt = (name) => args[args.indexOf(name) + 1];
  assert.equal(opt('--select-catalogers'), 'python');
  assert.equal(opt('--source-name'), 'demo');
  assert.equal(opt('--source-version'), '1.0.0');
  assert.equal(opt('-o'), 'spdx-json=/out/demo-1.0.0.spdx.json');
  assert.equal(args[args.length - 1], '-q');

  // each ecosystem with its own catalogers; the rest get the defaults without the GitHub Actions ones
  const sel = (eco) => {
    const a = sbom.scanArgs(p(eco, 'web'), { files, others: [] });
    return a[a.indexOf('--select-catalogers') + 1];
  };
  assert.equal(sel('node'), 'javascript');
  assert.equal(sel('gradle'), 'java');
  assert.equal(sel('dotnet'), 'dotnet');
  assert.equal(sel('debian'), '-github-actions');
  assert.equal(sel('cmake'), '-github-actions');

  // a nested project leaves out only what is below it; no version, no --source-version
  const web = sbom.scanArgs(p('node', 'web', 'web'), { outputDir: path.join(root, '_packages'), others, files });
  assert.ok(!web.includes('--source-version'));
  assert.deepEqual(web.filter((a) => a.startsWith('./')), []);

  // an image project is scanned as the image it built, with the engine that built it
  const img = sbom.scanArgs(p('docker', '.'), { version: '2.0.0', images: ['ghcr.io/acme/app:2.0.0', 'ghcr.io/acme/app:latest'], engine: 'podman', files: { cyclonedx: '/out/app.cdx.json' }, others });
  assert.equal(img[1], 'podman:ghcr.io/acme/app:2.0.0');
  assert.ok(!img.includes('--exclude') && !img.includes('--select-catalogers'));
  assert.equal(img[img.indexOf('-o') + 1], 'cyclonedx-json=/out/app.cdx.json');
});

test('sbom: file names follow the package, and another project of the same name gets its path', () => {
  const out = tmp();
  const p = { name: '@acme/web', path: 'apps/web' };
  assert.deepEqual(sbom.fileNames(p, '1.2.3', ['spdx', 'cyclonedx'], out), { spdx: path.join(out, 'acme-web-1.2.3.spdx.json'), cyclonedx: path.join(out, 'acme-web-1.2.3.cdx.json') });
  assert.deepEqual(sbom.fileNames(p, '', ['spdx'], out), { spdx: path.join(out, 'acme-web.spdx.json') });
  write(path.join(out, 'acme-web-1.2.3.spdx.json'), '{}');
  assert.deepEqual(sbom.fileNames(p, '1.2.3', ['spdx'], out), { spdx: path.join(out, 'acme-web-1.2.3-apps-web.spdx.json') });
  assert.deepEqual(sbom.fileNames({ name: '@acme/web', path: '.' }, '1.2.3', ['spdx'], out), { spdx: path.join(out, 'acme-web-1.2.3-root.spdx.json') });

  // the version the package got: a tag build stamps Helm charts, not crates
  assert.equal(sbom.packageVersion({ ecosystem: 'rust', version: '0.4.0' }, '1.3.0'), '0.4.0');
  assert.equal(sbom.packageVersion({ ecosystem: 'rust', version: null }, '1.3.0'), '1.3.0');
  assert.equal(sbom.packageVersion({ ecosystem: 'helm', version: '0.5.0' }, '1.3.0'), '1.3.0');
  assert.equal(sbom.packageVersion({ ecosystem: 'helm', version: '0.5.0' }, ''), '0.5.0');
  assert.equal(sbom.packageVersion({ ecosystem: 'go', version: null }, ''), '');
});

// A stand-in syft: reports the pinned version, writes a small document for each -o and logs its arguments.
const FAKE_SYFT = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'version') { console.log('Application: syft'); console.log('Version: ${V}'); process.exit(0); }
fs.appendFileSync(process.env.FAKE_SYFT_LOG, JSON.stringify({ cwd: process.cwd(), args, update: process.env.SYFT_CHECK_FOR_APP_UPDATE }) + '\\n');
if (process.env.FAKE_SYFT_FAIL) { console.error('syft: failed'); process.exit(1); }
const name = args[args.indexOf('--source-name') + 1];
for (let i = 0; i < args.length; i++) {
  if (args[i] !== '-o') continue;
  const [format, file] = args[i + 1].split('=');
  const doc = format === 'spdx-json' ? { spdxVersion: 'SPDX-2.3', name, packages: [] } : { bomFormat: 'CycloneDX', specVersion: '1.7', metadata: { component: { name } } };
  fs.writeFileSync(file, JSON.stringify(doc));
}
`;

function runBuild(dir, vars) {
  const out = path.join(tmp(), 'output');
  fs.writeFileSync(out, '');
  const childEnv = { ...process.env };
  for (const k of Object.keys(childEnv)) if (/^(INPUT_|UPB_|GITHUB_|RUNNER_|npm_config_|FAKE_)/i.test(k)) delete childEnv[k];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'main.js'), 'build'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...childEnv, GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: out, INPUT_PATH: '.', INPUT_OUTPUT_DIR: '_packages', INPUT_CACHE: 'false', ...vars },
  });
  const outputs = {};
  const lines = fs.readFileSync(out, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([\w-]+)<<(\S+)$/);
    if (!m) continue;
    const value = [];
    while (lines[++i] !== m[2]) value.push(lines[i]);
    outputs[m[1]] = value.join('\n');
  }
  return { ...r, outputs };
}

test('sbom: the build writes one per project, next to its packages and in SHA256SUMS', { skip: !posix && 'stand-in scripts need a POSIX shell' }, () => {
  const dir = tmp();
  write(path.join(dir, 'package.json'), '{"name":"@acme/web","version":"1.2.3"}\n');
  write(path.join(dir, 'package-lock.json'), '{"name":"@acme/web","version":"1.2.3","lockfileVersion":3,"packages":{}}\n');
  // a nested project of another ecosystem, which the root's SBOM leaves out
  write(path.join(dir, 'tools', 'pyproject.toml'), '[project]\nname = "tools"\nversion = "0.1.0"\n[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n');
  // the root builds with npm pack; the nested one is not built here
  write(path.join(dir, 'package-builder.json'), JSON.stringify({ projects: { 'node:.': { install: [], build: [] }, 'python:tools': { skip: 'not in this test' } } }));
  const bin = tmp();
  write(path.join(bin, 'syft'), FAKE_SYFT);
  fs.chmodSync(path.join(bin, 'syft'), 0o755);
  const log = path.join(tmp(), 'syft.log');
  const PATH = [bin, process.env.PATH].join(path.delimiter);

  const r = runBuild(dir, { PATH, FAKE_SYFT_LOG: log, INPUT_SBOM: 'spdx, cyclonedx', RUNNER_TOOL_CACHE: tmp() });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pkgs = path.join(dir, '_packages', 'node');
  assert.deepEqual(fs.readdirSync(pkgs).sort(), ['acme-web-1.2.3.cdx.json', 'acme-web-1.2.3.spdx.json', 'acme-web-1.2.3.tgz']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(pkgs, 'acme-web-1.2.3.spdx.json'), 'utf8')).name, '@acme/web');
  const sums = fs.readFileSync(path.join(dir, '_packages', 'SHA256SUMS'), 'utf8');
  for (const f of ['node/acme-web-1.2.3.tgz', 'node/acme-web-1.2.3.spdx.json', 'node/acme-web-1.2.3.cdx.json']) assert.match(sums, new RegExp(`^[0-9a-f]{64}  ${f.replace(/\./g, '\\.')}$`, 'm'));
  assert.equal(JSON.parse(r.outputs.artifacts).length, 3);
  assert.equal(r.outputs.count, '3');

  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 1);
  const { cwd, args, update } = calls[0];
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(dir));
  assert.equal(update, 'false');
  assert.deepEqual(args.slice(0, 2), ['scan', 'dir:.']);
  assert.ok(args.includes('./_packages/**') && args.includes('./tools/**'), args.join(' '));
  assert.equal(args[args.indexOf('--select-catalogers') + 1], 'javascript');
  assert.equal(args[args.indexOf('--source-version') + 1], '1.2.3');
  assert.match(r.stdout, /▶ sbom: spdx, cyclonedx \(Syft\)/);

  // a failing scan fails the project
  const failed = runBuild(dir, { PATH, FAKE_SYFT_LOG: log, FAKE_SYFT_FAIL: '1', INPUT_SBOM: 'true', RUNNER_TOOL_CACHE: tmp() });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /node:\.: command failed \(exit code 1\): .*syft scan dir:\./);
  assert.equal(failed.outputs.failed, 'node:.');

  // off by default
  const plain = runBuild(dir, { PATH, FAKE_SYFT_LOG: log, RUNNER_TOOL_CACHE: tmp() });
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.deepEqual(fs.readdirSync(pkgs), ['acme-web-1.2.3.tgz']);

  // a wrong value stops before anything is built
  const bad = runBuild(dir, { PATH, FAKE_SYFT_LOG: log, INPUT_SBOM: 'xml' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /sbom must be true, false, spdx, cyclonedx or both \(got 'xml'\)/);
});
