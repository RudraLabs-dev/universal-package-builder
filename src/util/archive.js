'use strict';
// Just enough of tar, gzip and zip to look inside package files without any
// dependency: list the entries of a .tar (seeking past file contents, so a
// multi-gigabyte image tarball costs a few reads), stream a .tgz and keep only
// the entries asked for, and read single files out of a .zip (.whl, .nupkg).
// extractFile writes one file of a downloaded tool's .tar.gz or .zip to disk.
const fs = require('fs');
const zlib = require('zlib');

const BLOCK = 512;
const MAX_ENTRY = 8 * 1024 * 1024; // never buffer a wanted entry larger than this

const cstr = (buf) => {
  const end = buf.indexOf(0);
  return buf.toString('utf8', 0, end === -1 ? buf.length : end);
};

function tarNumber(buf) {
  if (buf[0] & 0x80) {
    // base-256 (GNU) for sizes over 8 GiB
    let n = 0;
    for (let i = 1; i < buf.length; i++) n = n * 256 + buf[i];
    return n;
  }
  const s = buf.toString('latin1').replace(/[\0 ]+$/, '').trim();
  return s ? parseInt(s, 8) || 0 : 0;
}

function parsePax(buf) {
  const out = {};
  let i = 0;
  while (i < buf.length) {
    const sp = buf.indexOf(0x20, i);
    if (sp === -1) break;
    const len = parseInt(buf.toString('latin1', i, sp), 10);
    if (!len) break;
    const rec = buf.toString('utf8', sp + 1, i + len - 1); // drop the trailing \n
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

const cleanName = (n) => n.replace(/^(\.\/)+/, '').replace(/\/+$/, '');

/** Parse one header block. Returns null for an all-zero (end) block. */
function parseHeader(h) {
  if (h.every((b) => b === 0)) return null;
  let name = cstr(h.subarray(0, 100));
  // POSIX ustar keeps a path prefix; GNU tar ("ustar  ") uses those bytes for other fields.
  if (h.toString('latin1', 257, 263) === 'ustar\0') {
    const prefix = cstr(h.subarray(345, 500));
    if (prefix) name = `${prefix}/${name}`;
  }
  const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]);
  return { name, type, size: tarNumber(h.subarray(124, 136)) };
}

const padded = (n) => Math.ceil(n / BLOCK) * BLOCK;

/**
 * Entries of an uncompressed tar file: [{name, type, size, offset}].
 * File contents are skipped with positioned reads; nothing big is loaded.
 */
function tarList(file) {
  const fd = fs.openSync(file, 'r');
  try {
    return tarListFd(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Read named regular files from an uncompressed tar: {name: Buffer}. */
function tarRead(file, names) {
  const wanted = new Set(names);
  const fd = fs.openSync(file, 'r');
  try {
    const out = {};
    for (const e of tarListFd(fd)) {
      if ((e.type === '0' || e.type === '7') && wanted.has(e.name)) {
        if (e.size > MAX_ENTRY) throw new Error(`tar: ${e.name} is too large to read`);
        const b = Buffer.alloc(e.size);
        fs.readSync(fd, b, 0, e.size, e.offset);
        out[e.name] = b;
      }
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function tarListFd(fd) {
  const read = (pos, len) => {
    const b = Buffer.alloc(len);
    const n = fs.readSync(fd, b, 0, len, pos);
    return n === len ? b : b.subarray(0, n);
  };
  return tarEntries(read, fs.fstatSync(fd).size);
}

/** The entries of a tar, through `read(pos, len)`: a file or a buffer. */
function tarEntries(read, total) {
  const out = [];
  let pos = 0;
  let longName = null;
  let pax = null;
  while (pos + BLOCK <= total) {
    const block = read(pos, BLOCK);
    if (block.length < BLOCK) break;
    const h = parseHeader(block);
    if (!h) break;
    const size = pax && pax.size ? Number(pax.size) : h.size;
    const data = pos + BLOCK;
    if (h.type === 'x' || h.type === 'L') {
      if (size > MAX_ENTRY) throw new Error('tar: oversized extended header');
      const body = read(data, size);
      if (h.type === 'L') longName = cstr(body);
      else pax = parsePax(body);
    } else if (h.type !== 'g') {
      out.push({ name: cleanName((pax && pax.path) || longName || h.name), type: h.type, size, offset: data });
      longName = null;
      pax = null;
    }
    pos = data + padded(size);
  }
  return out;
}

/**
 * Stream a gzip-compressed tar and collect the regular files `want(name)` asks
 * for (each up to 8 MiB). `stop(found)` may end the scan early.
 * Resolves to {names: [...all entry names seen], files: {name: Buffer}}.
 */
function tgzScan(file, want, stop = () => false) {
  return new Promise((resolve, reject) => {
    const names = [];
    const files = {};
    let pending = Buffer.alloc(0);
    let skip = 0; // bytes to drop (content we do not want + padding)
    let collect = null; // {name, size, chunks, got, kind}
    let longName = null;
    let pax = null;
    let settled = false;

    const input = fs.createReadStream(file);
    const gunzip = zlib.createGunzip();
    const end = (err) => {
      if (settled) return;
      settled = true;
      input.destroy();
      gunzip.destroy();
      if (err) reject(err);
      else resolve({ names, files });
    };

    const step = () => {
      for (;;) {
        if (skip) {
          const n = Math.min(skip, pending.length);
          pending = pending.subarray(n);
          skip -= n;
          if (skip) return true;
        }
        if (collect) {
          const n = Math.min(collect.size - collect.got, pending.length);
          collect.chunks.push(pending.subarray(0, n));
          collect.got += n;
          pending = pending.subarray(n);
          if (collect.got < collect.size) return true;
          const body = Buffer.concat(collect.chunks);
          if (collect.kind === 'L') longName = cstr(body);
          else if (collect.kind === 'x') pax = parsePax(body);
          else files[collect.name] = body;
          skip = padded(collect.size) - collect.size;
          collect = null;
          if (stop(files)) return false;
          continue;
        }
        if (pending.length < BLOCK) return true;
        const h = parseHeader(pending.subarray(0, BLOCK));
        pending = pending.subarray(BLOCK);
        if (!h) return false;
        const size = pax && pax.size ? Number(pax.size) : h.size;
        if (h.type === 'x' || h.type === 'L') {
          if (size > MAX_ENTRY) throw new Error('tar: oversized extended header');
          collect = { kind: h.type, size, chunks: [], got: 0 };
          continue;
        }
        if (h.type === 'g') {
          skip = padded(size);
          continue;
        }
        const name = cleanName((pax && pax.path) || longName || h.name);
        longName = null;
        pax = null;
        names.push(name);
        if ((h.type === '0' || h.type === '7') && size <= MAX_ENTRY && want(name)) collect = { kind: 'file', name, size, chunks: [], got: 0 };
        else skip = padded(size);
      }
    };

    gunzip.on('data', (chunk) => {
      if (settled) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      try {
        if (!step()) end();
      } catch (e) {
        end(e);
      }
    });
    gunzip.on('end', () => end());
    gunzip.on('error', (e) => end(e));
    input.on('error', (e) => end(e));
    input.pipe(gunzip);
  });
}

// ------------------------------------------------------------------ zip

/** Central directory of a zip file: [{name, method, csize, size, local}]. */
function zipList(fd) {
  const total = fs.fstatSync(fd).size;
  const tailLen = Math.min(total, 65557);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, total - tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('zip: end of central directory not found');
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error('zip: zip64 archives are not supported');
  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOffset);
  const out = [];
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.length; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: bad central directory');
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    out.push({
      name: cd.toString('utf8', p + 46, p + 46 + nameLen),
      method: cd.readUInt16LE(p + 10),
      csize: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      local: cd.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zipEntry(fd, e, max = MAX_ENTRY) {
  if (e.size > max || e.csize > max) throw new Error(`zip: ${e.name} is too large to read`);
  const lh = Buffer.alloc(30);
  fs.readSync(fd, lh, 0, 30, e.local);
  if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error('zip: bad local header');
  const start = e.local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const data = Buffer.alloc(e.csize);
  fs.readSync(fd, data, 0, e.csize, start);
  if (e.method === 0) return data;
  if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: max });
  throw new Error(`zip: compression method ${e.method} is not supported`);
}

/** Names in a zip and the content of the entries `want(name)` selects. */
function zipRead(file, want) {
  const fd = fs.openSync(file, 'r');
  try {
    const entries = zipList(fd);
    const files = {};
    for (const e of entries) if (!e.name.endsWith('/') && want(e.name)) files[e.name] = zipEntry(fd, e);
    return { names: entries.map((e) => e.name), files };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Write the regular file `entry` of a .tar.gz or .zip archive to `dest`. Meant for a download
 * whose checksum was checked: the entry is read into memory, up to `max` bytes.
 */
function extractFile(archive, entry, dest, max = 1024 * 1024 * 1024) {
  const fd = fs.openSync(archive, 'r');
  let data = null;
  try {
    const magic = Buffer.alloc(2);
    fs.readSync(fd, magic, 0, 2, 0);
    if (magic[0] === 0x50 && magic[1] === 0x4b) {
      const e = zipList(fd).find((x) => cleanName(x.name) === entry);
      if (!e) throw new Error(`zip: ${entry} not found in ${archive}`);
      data = zipEntry(fd, e, max);
    } else if (magic[0] === 0x1f && magic[1] === 0x8b) {
      const tar = zlib.gunzipSync(fs.readFileSync(archive), { maxOutputLength: max });
      const e = tarEntries((pos, len) => tar.subarray(pos, pos + len), tar.length).find((x) => (x.type === '0' || x.type === '7') && x.name === entry);
      if (!e) throw new Error(`tar: ${entry} not found in ${archive}`);
      data = tar.subarray(e.offset, e.offset + e.size);
    } else throw new Error(`${archive} is neither a .tar.gz nor a .zip`);
  } finally {
    fs.closeSync(fd);
  }
  fs.writeFileSync(dest, data);
}

module.exports = { tarList, tarRead, tgzScan, zipRead, extractFile, parsePax, parseHeader };
