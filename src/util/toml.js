'use strict';
// A forgiving TOML reader: enough for pyproject.toml, Cargo.toml and
// rust-toolchain.toml (tables, array tables, dotted/quoted keys, strings,
// numbers, booleans, arrays, inline tables, multi-line strings/arrays).
// It never throws on unknown syntax: unparseable values are kept as raw text.

function stripComment(line) {
  let inS = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inS) {
      if (c === '\\' && inS === '"') i++;
      else if (c === inS) inS = null;
    } else if (c === '"' || c === "'") inS = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

function splitKey(key) {
  const parts = [];
  let cur = '';
  let inS = null;
  for (const c of key.trim()) {
    if (inS) {
      if (c === inS) inS = null;
      else cur += c;
    } else if (c === '"' || c === "'") inS = c;
    else if (c === '.') {
      parts.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  parts.push(cur.trim());
  return parts;
}

function balanced(s) {
  let depth = 0;
  let inS = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inS) {
      if (c === '\\' && inS === '"') i++;
      else if (c === inS) inS = null;
    } else if (c === '"' || c === "'") inS = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0;
}

function splitTopLevel(body, sep) {
  const out = [];
  let depth = 0;
  let inS = null;
  let last = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inS) {
      if (c === '\\' && inS === '"') i++;
      else if (c === inS) inS = null;
    } else if (c === '"' || c === "'") inS = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === sep && depth === 0) {
      out.push(body.slice(last, i));
      last = i + 1;
    }
  }
  out.push(body.slice(last));
  return out.map((s) => s.trim()).filter((s) => s !== '');
}

function unescape(s) {
  return s.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e) => {
    if (e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' }[e] ?? e;
  });
}

function parseValue(raw) {
  const v = raw.trim();
  if (v.startsWith('"""')) return unescape(v.slice(3, v.lastIndexOf('"""')).replace(/^\r?\n/, ''));
  if (v.startsWith("'''")) return v.slice(3, v.lastIndexOf("'''")).replace(/^\r?\n/, '');
  if (v.startsWith('"')) return unescape(v.slice(1, v.lastIndexOf('"')));
  if (v.startsWith("'")) return v.slice(1, v.lastIndexOf("'"));
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.startsWith('[')) return splitTopLevel(v.slice(1, v.lastIndexOf(']')).replace(/#[^\n]*/g, ''), ',').map(parseValue);
  if (v.startsWith('{')) {
    const obj = {};
    for (const pair of splitTopLevel(v.slice(1, v.lastIndexOf('}')), ',')) {
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      setPath(obj, splitKey(pair.slice(0, eq)), parseValue(pair.slice(eq + 1)));
    }
    return obj;
  }
  if (/^[+-]?\d[\d_]*$/.test(v)) return Number(v.replace(/_/g, ''));
  if (/^[+-]?\d[\d_]*\.\d+([eE][+-]?\d+)?$/.test(v)) return Number(v.replace(/_/g, ''));
  return v; // dates and anything exotic stay as text
}

function ensurePath(obj, keys) {
  let cur = obj;
  for (const k of keys) {
    if (Array.isArray(cur[k])) cur = cur[k][cur[k].length - 1];
    else {
      if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {};
      cur = cur[k];
    }
  }
  return cur;
}

function setPath(obj, keys, value) {
  ensurePath(obj, keys.slice(0, -1))[keys[keys.length - 1]] = value;
}

function parse(text) {
  const root = {};
  let cur = root;
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]).trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^\[\[\s*(.+?)\s*\]\]$/))) {
      const keys = splitKey(m[1]);
      const parent = ensurePath(root, keys.slice(0, -1));
      const last = keys[keys.length - 1];
      if (!Array.isArray(parent[last])) parent[last] = [];
      const obj = {};
      parent[last].push(obj);
      cur = obj;
      continue;
    }
    if ((m = line.match(/^\[\s*(.+?)\s*\]$/))) {
      cur = ensurePath(root, splitKey(m[1]));
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq);
    let value = line.slice(eq + 1).trim();
    const triple = value.startsWith('"""') ? '"""' : value.startsWith("'''") ? "'''" : null;
    if (triple) {
      while (value.indexOf(triple, 3) < 0 && i + 1 < lines.length) value += '\n' + lines[++i];
    } else if (value.startsWith('[') || value.startsWith('{')) {
      while (!balanced(value) && i + 1 < lines.length) value += '\n' + stripComment(lines[++i]);
    }
    setPath(cur, splitKey(key), parseValue(value));
  }
  return root;
}

module.exports = { parse };
