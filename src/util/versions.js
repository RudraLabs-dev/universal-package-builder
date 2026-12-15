'use strict';
// Toolchain version discovery helpers shared by ecosystem detectors.
const fsx = require('./fsx');

/** Parse asdf / mise `.tool-versions` (closest one wins). */
function toolVersions(dir, root) {
  const file = fsx.findUp(dir, root, ['.tool-versions']);
  const out = {};
  if (!file) return out;
  for (const line of (fsx.readText(file) || '').split(/\r?\n/)) {
    const t = line.replace(/#.*/, '').trim();
    if (!t) continue;
    const [tool, ver] = t.split(/\s+/);
    if (tool && ver) out[tool] = ver;
  }
  return out;
}

/** First meaningful line of the closest version file (e.g. .nvmrc, .python-version). */
function versionFile(dir, root, names) {
  const file = fsx.findUp(dir, root, names);
  if (!file) return null;
  for (const line of (fsx.readText(file) || '').split(/\r?\n/)) {
    const t = line.replace(/#.*/, '').trim();
    if (t) return t;
  }
  return null;
}

function parts(v) {
  return String(v)
    .replace(/^[^\d]*/, '')
    .split(/[.\-+_]/)
    .map((x) => parseInt(x, 10))
    .filter((n) => !Number.isNaN(n));
}

function compare(a, b) {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function pickMax(list) {
  const vals = list.filter(Boolean);
  if (!vals.length) return null;
  // Prefer numeric versions; keep aliases (lts/*, stable) only when nothing numeric exists.
  const numeric = vals.filter((v) => /^\D{0,2}\d/.test(v));
  if (!numeric.length) return vals[0];
  return numeric.reduce((a, b) => (compare(b, a) > 0 ? b : a));
}

/** "1.8" -> "8", "17.0.2" -> "17", "21" -> "21" */
function javaMajor(v) {
  if (v === null || v === undefined) return null;
  const p = parts(v);
  if (!p.length) return null;
  return String(p[0] === 1 && p.length > 1 ? p[1] : p[0]);
}

/**
 * Turn a PEP 440 / Poetry python constraint into something actions/setup-python
 * understands. Returns null when "any recent 3.x" satisfies it.
 */
function pythonFromSpec(spec) {
  if (!spec || typeof spec !== 'string') return null;
  const clauses = spec.replace(/\s+/g, '').split(/[,|]+/).filter(Boolean);
  let upper = null;
  for (const c of clauses) {
    let m;
    if ((m = c.match(/^==?(\d+)\.(\d+)(?:\.(\d+))?(\.\*)?$/))) return m[3] && !m[4] ? `${m[1]}.${m[2]}.${m[3]}` : `${m[1]}.${m[2]}`;
    if ((m = c.match(/^~=(\d+)\.(\d+)\.\d+$/))) return `${m[1]}.${m[2]}`;
    if ((m = c.match(/^~(\d+)\.(\d+)(?:\.\d+)?$/))) return `${m[1]}.${m[2]}`; // poetry tilde
    if ((m = c.match(/^<(\d+)\.(\d+)(?:\.0)?$/))) {
      const cand = `${m[1]}.${Number(m[2]) - 1}`;
      if (Number(m[2]) > 0 && (!upper || compare(cand, upper) < 0)) upper = cand;
    }
    if ((m = c.match(/^<=(\d+)\.(\d+)/))) {
      const cand = `${m[1]}.${m[2]}`;
      if (!upper || compare(cand, upper) < 0) upper = cand;
    }
  }
  return upper;
}

/** First integer major found in an engines-style range, unless it is an open lower bound. */
function nodeFromEngines(range) {
  if (!range || typeof range !== 'string') return null;
  const r = range.trim();
  if (/^>=?\s*\d+(\.\d+)*(\.x)?$/.test(r) || r === '*' || r === 'x') return null; // open-ended: runner default is fine
  const m = r.match(/(\d+)/);
  return m ? m[1] : null;
}

module.exports = { toolVersions, versionFile, compare, pickMax, javaMajor, pythonFromSpec, nodeFromEngines };
