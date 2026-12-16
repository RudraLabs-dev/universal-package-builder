'use strict';
// Builds small but real package files for the publish tests: tar/tgz/zip are
// written here in JavaScript, so the tests need no tar or zip on the runner.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

function tarHeader(name, size, type = '0') {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148); // checksum placeholder
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

/** A tar archive of {name: string|Buffer}. */
function tar(entries) {
  const parts = [];
  for (const [name, body] of Object.entries(entries)) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
    parts.push(tarHeader(name, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip archive (deflated entries) of {name: string|Buffer}. */
function zip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, body] of Object.entries(entries)) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const comp = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    local.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const tgz = (entries) => zlib.gzipSync(tar(entries));

const npmTgz = (pkg) => tgz({ 'package/package.json': JSON.stringify(pkg), 'package/index.js': 'module.exports = 1;\n' });
const wheel = (name, version) =>
  zip({
    [`${name}/__init__.py`]: '',
    [`${name}-${version}.dist-info/METADATA`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n`,
    [`${name}-${version}.dist-info/WHEEL`]: 'Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n',
    [`${name}-${version}.dist-info/RECORD`]: '',
  });
const sdist = (name, version) => tgz({ [`${name}-${version}/PKG-INFO`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n`, [`${name}-${version}/setup.py`]: '' });
const nupkg = (id, version) => zip({ [`${id}.nuspec`]: `<?xml version="1.0"?><package><metadata><id>${id}</id><version>${version}</version><authors>x</authors></metadata></package>`, [`lib/net8.0/${id}.dll`]: 'MZ' });
const gem = (name, version, platform = 'ruby') =>
  tar({
    'metadata.gz': zlib.gzipSync(`--- !ruby/object:Gem::Specification\nname: ${name}\nversion: !ruby/object:Gem::Version\n  version: ${version}\nplatform: ${platform}\n`),
    'data.tar.gz': tgz({ 'lib/x.rb': '' }),
  });
const image = (tags) => tar({ 'manifest.json': JSON.stringify([{ Config: 'cfg.json', RepoTags: tags, Layers: [] }]), 'cfg.json': '{"architecture":"amd64","os":"linux"}' });
const chart = (name, version) => tgz({ [`${name}/Chart.yaml`]: `apiVersion: v2\nname: ${name}\nversion: ${version}\n`, [`${name}/values.yaml`]: '' });

/** Write {relpath: Buffer} below `dir` and a SHA256SUMS like the build writes. */
function writePackages(dir, files, { sums = true } = {}) {
  const lines = [];
  for (const [rel, data] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    lines.push(`${crypto.createHash('sha256').update(data).digest('hex')}  ${rel}`);
  }
  if (sums) fs.writeFileSync(path.join(dir, 'SHA256SUMS'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, '.package-builder-output'), 'marker\n');
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

module.exports = { tar, tgz, zip, npmTgz, wheel, sdist, nupkg, gem, image, chart, writePackages, sha256 };
