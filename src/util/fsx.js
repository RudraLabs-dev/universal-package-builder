'use strict';
const fs = require('fs');
const path = require('path');

function stat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}
const exists = (p) => stat(p) !== null;
const isFile = (p) => !!stat(p)?.isFile();
const isDir = (p) => !!stat(p)?.isDirectory();

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function readJson(p) {
  const t = readText(p);
  if (t === null) return null;
  try {
    return JSON.parse(t.replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

function listDir(p) {
  try {
    return fs.readdirSync(p, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Walk up from `start` to `stop` (inclusive) and return the first existing path among `names`. */
function findUp(start, stop, names) {
  let dir = path.resolve(start);
  const end = path.resolve(stop);
  for (;;) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (exists(p)) return p;
    }
    if (dir === end) return null;
    const parent = path.dirname(dir);
    if (parent === dir || !isInside(parent, end)) return null;
    dir = parent;
  }
}

/** True when `child` is `parent` or lives below it. */
function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Files (relative, posix separators) below `root`, honouring an ignore predicate for directories. */
function walkFiles(root, { ignoreDir = () => false, maxDepth = Infinity } = {}) {
  const out = [];
  const rec = (dir, rel, depth) => {
    for (const e of listDir(dir)) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < maxDepth && !ignoreDir(e.name, abs)) rec(abs, r, depth + 1);
      } else if (e.isFile()) out.push(r);
    }
  };
  rec(root, '', 0);
  return out;
}

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}

function copyInto(src, destDir, destName) {
  mkdirp(destDir);
  let name = destName || path.basename(src);
  let dest = path.join(destDir, name);
  if (path.resolve(src) === path.resolve(dest)) return dest;
  // Never silently overwrite an artifact produced by another project.
  if (exists(dest)) {
    const ext = name.match(/(\.tar\.(gz|xz|bz2|zst)|\.[^.]+)$/)?.[0] || '';
    const base = name.slice(0, name.length - ext.length);
    let i = 2;
    while (exists(path.join(destDir, `${base}-${i}${ext}`))) i++;
    name = `${base}-${i}${ext}`;
    dest = path.join(destDir, name);
  }
  fs.copyFileSync(src, dest);
  return dest;
}

const toPosix = (p) => p.split(path.sep).join('/');

module.exports = { stat, exists, isFile, isDir, readText, readJson, listDir, findUp, isInside, walkFiles, mkdirp, copyInto, toPosix };
