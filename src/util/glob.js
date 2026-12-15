'use strict';
// Small, dependency-free glob implementation: `*`, `?`, `**`, `{a,b}` and
// `!negation`. Paths are matched with posix separators.
const path = require('path');
const fsx = require('./fsx');

/** Expand `{a,b}` alternatives (nested braces supported). */
function expandBraces(pattern) {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}' && depth > 0) {
      depth--;
      if (depth === 0) {
        const body = pattern.slice(start + 1, i);
        const parts = [];
        let d = 0;
        let last = 0;
        for (let j = 0; j < body.length; j++) {
          if (body[j] === '{') d++;
          else if (body[j] === '}') d--;
          else if (body[j] === ',' && d === 0) {
            parts.push(body.slice(last, j));
            last = j + 1;
          }
        }
        parts.push(body.slice(last));
        if (parts.length < 2) continue; // `{x}` is literal
        const pre = pattern.slice(0, start);
        const post = pattern.slice(i + 1);
        return parts.flatMap((p) => expandBraces(pre + p + post));
      }
    }
  }
  return [pattern];
}

const hasMagic = (s) => /[*?[]/.test(s);

function segmentToRegExp(seg) {
  let re = '';
  for (const c of seg) {
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Convert a full (brace-free or braced) glob into a RegExp matching posix relative paths. */
function globToRegExp(glob) {
  const alts = expandBraces(glob).map((g) => {
    let re = '';
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === '*' && g[i + 1] === '*') {
        if (g[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return re;
  });
  return new RegExp(`^(?:${alts.join('|')})$`);
}

const DEFAULT_SKIP = new Set(['.git', 'node_modules']);

/**
 * Find files under `root` matching `patterns` (relative to root, may start with `../`).
 * Returns absolute paths. `skipAbs` is a list of absolute directories never descended into.
 */
function matchFiles(root, patterns, { skipAbs = [] } = {}) {
  const positives = [];
  const negatives = [];
  for (const p of patterns) {
    if (p.startsWith('!')) negatives.push(globToRegExp(p.slice(1)));
    else positives.push(...expandBraces(p));
  }
  const skip = skipAbs.map((s) => path.resolve(s));
  const skipped = (abs) => skip.some((s) => fsx.isInside(abs, s));
  const found = new Set();

  const walk = (dir, segs, idx, rel) => {
    if (idx === segs.length) return;
    const seg = segs[idx];
    const last = idx === segs.length - 1;
    if (seg === '**') {
      walk(dir, segs, idx + 1, rel); // zero directories
      for (const e of fsx.listDir(dir)) {
        if (!e.isDirectory() || DEFAULT_SKIP.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        if (skipped(abs)) continue;
        walk(abs, segs, idx, rel ? `${rel}/${e.name}` : e.name);
      }
      return;
    }
    if (!hasMagic(seg)) {
      const abs = path.join(dir, seg);
      const r = seg === '..' || seg === '.' ? rel : rel ? `${rel}/${seg}` : seg;
      if (last) {
        if (fsx.isFile(abs)) found.add(path.resolve(abs) + '\0' + (rel ? `${rel}/${seg}` : seg));
      } else if (fsx.isDir(abs) && (seg === '..' || !skipped(abs))) walk(abs, segs, idx + 1, r);
      return;
    }
    const re = segmentToRegExp(seg);
    for (const e of fsx.listDir(dir)) {
      if (!re.test(e.name)) continue;
      const abs = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (last) {
        if (e.isFile()) found.add(path.resolve(abs) + '\0' + r);
      } else if (e.isDirectory() && !DEFAULT_SKIP.has(e.name) && !skipped(abs)) walk(abs, segs, idx + 1, r);
    }
  };

  for (const p of positives) walk(path.resolve(root), p.split('/').filter((s) => s !== ''), 0, '');

  const out = [];
  for (const entry of found) {
    const [abs, rel] = entry.split('\0');
    if (negatives.some((re) => re.test(rel))) continue;
    if (skipped(abs)) continue;
    out.push(abs);
  }
  return [...new Set(out)].sort();
}

module.exports = { expandBraces, globToRegExp, matchFiles };
