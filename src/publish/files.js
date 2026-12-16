'use strict';
// Finds the package files in the publish folder, checks them against the
// SHA256SUMS files the build wrote, and works out what each file is by looking
// inside it (an npm tarball, a Helm chart and a Python sdist are all .tgz).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const fsx = require('../util/fsx');
const archive = require('../util/archive');

const MARKER = '.package-builder-output';
const SUMS = 'SHA256SUMS';
const MAX_INSPECT = 512 * 1024 * 1024; // compressed .tgz bigger than this are not opened

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** Lines of a SHA256SUMS file: [{hash, rel}]; `*` (binary mode) prefixes are accepted. */
function parseSums(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([0-9a-fA-F]{64}) [ *](.+)$/);
    if (m) out.push({ hash: m[1].toLowerCase(), rel: m[2] });
  }
  return out;
}

/**
 * Every package file below `root`, hashed, plus the result of the checksum
 * check. Hidden files, the builder's marker file and SHA256SUMS files are not
 * packages. A file whose hash differs from its SHA256SUMS line is an error;
 * the caller must not publish anything then.
 */
function collect(root) {
  const all = fsx.walkFiles(root);
  const sums = all.filter((r) => path.posix.basename(r) === SUMS);
  const packages = all.filter((r) => {
    const base = path.posix.basename(r);
    return base !== SUMS && base !== MARKER && !base.startsWith('.') && !r.split('/').some((s) => s.startsWith('.'));
  });
  const files = packages.map((rel) => {
    const abs = path.join(root, rel);
    return { rel, abs, name: path.basename(abs), size: fsx.stat(abs).size, sha256: sha256File(abs), listed: false };
  });
  const byAbs = new Map(files.map((f) => [path.resolve(f.abs), f]));
  const mismatched = [];
  const missing = [];
  for (const s of sums) {
    const dir = path.dirname(path.join(root, s));
    for (const { hash, rel } of parseSums(fsx.readText(path.join(root, s)) || '')) {
      const abs = path.resolve(dir, rel);
      if (!fsx.isInside(abs, dir)) {
        mismatched.push(`${s} lists ${rel}, which is outside its folder`);
        continue;
      }
      const f = byAbs.get(abs);
      if (!f) {
        if (!fsx.isFile(abs)) missing.push(fsx.toPosix(path.relative(root, abs)));
        continue;
      }
      if (f.sha256 !== hash) mismatched.push(`${f.rel}: sha256 is ${f.sha256}, ${s} says ${hash}`);
      else f.listed = true;
    }
  }
  return { files, sums, mismatched, missing, unlisted: sums.length ? files.filter((f) => !f.listed).map((f) => f.rel) : [] };
}

// ------------------------------------------------------------------ inspection

const unquote = (s) => String(s).trim().replace(/^(['"])(.*)\1$/, '$2');

/** Top-level `key: value` of a simple YAML document (Chart.yaml). */
function yamlTop(text, key) {
  const m = text.match(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm'));
  return m ? unquote(m[1].replace(/\s+#.*$/, '')) : null;
}

/** RFC 822 style header of PKG-INFO / METADATA. */
function metaHeader(text, key) {
  const m = text.match(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'mi'));
  return m ? m[1] : null;
}

function wheelInfo(name) {
  // {distribution}-{version}(-{build})?-{python}-{abi}-{platform}.whl (PEP 427)
  const m = name.match(/^([^-]+)-([^-]+)(?:-\d[^-]*)?-[^-]+-[^-]+-[^-]+\.whl$/i);
  return m ? { kind: 'wheel', name: m[1], version: m[2] } : { kind: 'wheel', name: null, version: null };
}

function nupkgInfo(file) {
  try {
    const { files } = archive.zipRead(file, (n) => !n.includes('/') && n.toLowerCase().endsWith('.nuspec'));
    const spec = Object.values(files)[0];
    if (spec) {
      const xml = spec.toString('utf8');
      const tag = (t) => (xml.match(new RegExp(`<${t}>\\s*([^<]+?)\\s*</${t}>`)) || [])[1] || null;
      return { kind: 'nupkg', name: tag('id'), version: tag('version') };
    }
  } catch {
    /* fall through */
  }
  return { kind: 'nupkg', name: null, version: null };
}

function gemInfo(file) {
  try {
    const meta = archive.tarRead(file, ['metadata.gz'])['metadata.gz'];
    if (meta) {
      const yaml = zlib.gunzipSync(meta, { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8');
      const name = yamlTop(yaml, 'name');
      const version = (yaml.match(/^version:\s*!ruby\/object:Gem::Version\s*\n\s+version:\s*(\S+)/m) || [])[1];
      const platform = yamlTop(yaml, 'platform') || 'ruby';
      return { kind: 'gem', name, version: version ? unquote(version) : null, platform };
    }
  } catch {
    /* fall through */
  }
  return { kind: 'gem', name: null, version: null, platform: 'ruby' };
}

async function tgzInfo(file, size) {
  if (size > MAX_INSPECT) return { kind: 'other' };
  const want = (n) => n === 'package/package.json' || /^[^/]+\/(Chart\.yaml|PKG-INFO)$/.test(n);
  const definitive = (found) => Object.keys(found).some((n) => n === 'package/package.json' || n.endsWith('/PKG-INFO'));
  let scan;
  try {
    scan = await archive.tgzScan(file, want, definitive);
  } catch {
    return { kind: 'other' };
  }
  const found = scan.files;
  if (found['package/package.json']) {
    let pkg = null;
    try {
      pkg = JSON.parse(found['package/package.json'].toString('utf8'));
    } catch {
      /* not an npm package after all */
    }
    if (pkg && typeof pkg.name === 'string' && typeof pkg.version === 'string') {
      return { kind: 'npm', name: pkg.name, version: pkg.version, private: pkg.private === true, publishConfig: pkg.publishConfig || {} };
    }
  }
  const pkgInfo = Object.keys(found).find((n) => n.endsWith('/PKG-INFO'));
  if (pkgInfo) {
    const t = found[pkgInfo].toString('utf8');
    return { kind: 'sdist', name: metaHeader(t, 'Name'), version: metaHeader(t, 'Version') };
  }
  const chart = Object.keys(found).find((n) => n.endsWith('/Chart.yaml'));
  if (chart) {
    const t = found[chart].toString('utf8');
    const name = yamlTop(t, 'name');
    const version = yamlTop(t, 'version');
    if (name && version) return { kind: 'chart', name, version };
  }
  return { kind: 'other' };
}

function imageInfo(file) {
  let entries;
  try {
    entries = archive.tarList(file);
  } catch {
    return { kind: 'other' };
  }
  const names = new Set(entries.map((e) => e.name));
  if (!names.has('manifest.json') && !(names.has('index.json') && names.has('oci-layout'))) return { kind: 'other' };
  const tags = [];
  try {
    const read = archive.tarRead(file, ['manifest.json', 'index.json']);
    if (read['manifest.json']) for (const m of JSON.parse(read['manifest.json'].toString('utf8'))) tags.push(...(m.RepoTags || []));
    if (!tags.length && read['index.json']) {
      for (const m of JSON.parse(read['index.json'].toString('utf8')).manifests || []) {
        const a = m.annotations || {};
        const ref = a['io.containerd.image.name'] || a['org.opencontainers.image.ref.name'];
        if (ref && ref.includes(':')) tags.push(ref);
      }
    }
  } catch {
    return { kind: 'image', tags: [] };
  }
  return { kind: 'image', tags: [...new Set(tags)] };
}

/** What a package file is: {kind, name, version, ...}. kind 'other' = release asset only. */
async function inspect(f) {
  const lower = f.name.toLowerCase();
  if (lower.endsWith('.whl')) return wheelInfo(f.name);
  if (lower.endsWith('.nupkg')) return nupkgInfo(f.abs);
  if (lower.endsWith('.snupkg')) return { kind: 'snupkg' };
  if (lower.endsWith('.gem')) return gemInfo(f.abs);
  if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) return tgzInfo(f.abs, f.size);
  if (lower.endsWith('.tar')) return imageInfo(f.abs);
  return { kind: 'other' };
}

module.exports = { collect, inspect, parseSums, sha256File, yamlTop, wheelInfo, SUMS, MARKER };
