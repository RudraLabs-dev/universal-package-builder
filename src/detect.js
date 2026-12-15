'use strict';
// Repository scan: find every buildable project, its ecosystem and the
// toolchain versions it asks for.
const path = require('path');
const fsx = require('./util/fsx');
const toml = require('./util/toml');
const versions = require('./util/versions');
const { globToRegExp } = require('./util/glob');
const { ECOSYSTEMS, BY_ID } = require('./ecosystems');

// Directories that never contain a project root of their own (deps, build output, VCS...).
const IGNORE_DIRS = new Set(['node_modules', 'bower_components', 'vendor', 'target', 'build', 'dist', 'out', 'bin', 'obj', 'venv', 'env', '__pycache__', 'site-packages', 'coverage', 'Pods', 'deps', '_build', 'tmp', 'temp']);

function makeCtx(dir, rel, root, names, env) {
  const cache = new Map();
  const read = (n) => {
    if (!cache.has(n)) cache.set(n, fsx.readText(path.join(dir, n)));
    return cache.get(n);
  };
  return {
    dir,
    rel,
    root,
    names,
    env,
    has: (n) => names.has(n) || (n.includes('/') && fsx.exists(path.join(dir, n))),
    read,
    json: (n) => {
      const t = read(n);
      if (t === null) return null;
      try {
        return JSON.parse(t.replace(/^﻿/, ''));
      } catch {
        return null;
      }
    },
    toml: (n) => {
      const t = read(n);
      return t === null ? null : toml.parse(t);
    },
    findUp: (ns) => fsx.findUp(dir, root, ns),
    versionFile: (ns) => versions.versionFile(dir, root, ns),
    toolVersions: () => versions.toolVersions(dir, root),
  };
}

function defaultRunsOn(eco) {
  if (eco.os.includes('linux')) return 'ubuntu-latest';
  if (eco.os.includes('macos')) return 'macos-latest';
  return 'windows-latest';
}

function normalize(eco, res, dir, rel, config) {
  const where = rel || '.';
  const id = `${eco.id}:${where}`;
  const cfg = (config.projects && config.projects[id]) || {};
  const toolchain = {};
  for (const [k, val] of Object.entries(res.toolchain || {})) toolchain[k] = val === undefined ? null : val;
  Object.assign(toolchain, cfg.toolchain || {});
  return {
    id,
    ecosystem: eco.id,
    label: eco.label,
    path: where,
    dir,
    name: res.name || path.basename(dir),
    version: res.version || null,
    toolchain,
    meta: res.meta || {},
    claims: !!res.claims,
    skip: cfg.skip ? (typeof cfg.skip === 'string' ? cfg.skip : 'skipped by config') : res.skip || null,
    runsOn: cfg['runs-on'] || res.runsOn || defaultRunsOn(eco),
    os: eco.os,
    config: cfg,
  };
}

/**
 * Breadth-first scan. Rules:
 *  - a project that "claims" its subtree (Maven reactor, Cargo/npm/uv workspace, .sln, ...)
 *    hides nested projects of the same ecosystem;
 *  - `make` is only reported when no language ecosystem owns the same directory;
 *  - hidden directories, dependency and build-output folders are never entered.
 */
function discover({ root, env, maxDepth = 3, ecosystems = null, exclude = [], outputDir = null, config = {} }) {
  root = path.resolve(root);
  const excludeRes = [...exclude, ...(config.exclude || [])].map((g) => globToRegExp(g.replace(/\/+$/, '')));
  const isExcluded = (rel) => excludeRes.some((re) => re.test(rel) || re.test(`${rel}/`));
  const claimed = {};
  const projects = [];
  const warnings = [];
  const queue = [{ dir: root, rel: '', depth: 0 }];

  while (queue.length) {
    const { dir, rel, depth } = queue.shift();
    const entries = fsx.listDir(dir);
    const names = new Set(entries.map((e) => e.name));
    const ctx = makeCtx(dir, rel, root, names, env);
    const here = [];
    for (const eco of ECOSYSTEMS) {
      if (ecosystems && !ecosystems.has(eco.id)) continue;
      if (!eco.match(names)) continue;
      if (eco.fallback && here.some((p) => !BY_ID[p.ecosystem].passive)) continue;
      if ((claimed[eco.id] || []).some((c) => c !== dir && fsx.isInside(dir, c))) continue;
      let res;
      try {
        res = eco.detect(ctx);
      } catch (e) {
        warnings.push(`${eco.id}: detection failed in ${rel || '.'}: ${e.message}`);
        continue;
      }
      if (!res) continue;
      here.push(normalize(eco, res, dir, rel, config));
      if (res.claims) (claimed[eco.id] = claimed[eco.id] || []).push(dir);
    }
    projects.push(...here);

    if (depth >= maxDepth) continue;
    const subdirs = entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of subdirs) {
      if (e.name.startsWith('.') || IGNORE_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (outputDir && fsx.isInside(abs, outputDir)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (isExcluded(r)) continue;
      queue.push({ dir: abs, rel: r, depth: depth + 1 });
    }
  }
  return { projects, warnings };
}

// ---------------------------------------------------------------------------
// Toolchain plan: which setup-* steps the composite action has to run.
// value '' => skip the setup step (tool not needed, or already on the runner and not pinned).
// ---------------------------------------------------------------------------
const TOOLCHAINS = [
  { key: 'node', output: 'node-version', bins: ['node'], def: 'lts/*', combine: 'max' },
  { key: 'python', output: 'python-version', bins: ['python3', 'python'], def: '3.x', combine: 'first' },
  { key: 'uv', output: 'setup-uv', bins: ['uv'], flag: true },
  { key: 'java', output: 'java-version', always: true, combine: 'max' },
  { key: 'java-distribution', output: 'java-distribution', def: 'temurin', combine: 'first', follows: 'java' },
  { key: 'gradle', output: 'setup-gradle', bins: ['gradle'], flag: true },
  { key: 'sbt', output: 'setup-sbt', bins: ['sbt'], flag: true },
  { key: 'go', output: 'go-version', always: true, combine: 'max' },
  { key: 'rust', output: 'rust-toolchain', bins: ['cargo'], def: 'stable', combine: 'first' },
  { key: 'dotnet', output: 'dotnet-version', bins: ['dotnet'], def: '10.0.x', combine: 'union' },
  { key: 'ruby', output: 'ruby-version', bins: ['ruby'], def: 'ruby', combine: 'first' },
  { key: 'php', output: 'php-version', bins: ['php'], def: 'latest', combine: 'first' },
  { key: 'dart', output: 'dart-sdk', bins: ['dart'], def: 'stable', combine: 'first' },
  { key: 'flutter', output: 'flutter-version', bins: ['flutter'], def: 'stable', combine: 'first' },
  { key: 'elixir', output: 'elixir-version', bins: ['mix'], def: '1.18', combine: 'first' },
  { key: 'otp', output: 'otp-version', bins: ['erl'], def: '27', combine: 'first' },
  { key: 'helm', output: 'setup-helm', bins: ['helm'], flag: true },
];

function toolchainPlan(projects, env) {
  const out = {};
  for (const t of TOOLCHAINS) {
    const rel = projects.filter((p) => Object.prototype.hasOwnProperty.call(p.toolchain, t.key));
    const vals = rel.map((p) => p.toolchain[t.key]).filter(Boolean);
    const installed = (t.bins || []).some((bin) => env.has(bin));
    let value = '';
    if (!rel.length) value = '';
    else if (t.flag) value = vals.length && !installed ? 'true' : '';
    else if (t.follows) value = out[TOOLCHAINS.find((x) => x.key === t.follows).output] ? vals[0] || t.def : '';
    else if (vals.length || t.always) {
      if (t.combine === 'max') value = versions.pickMax(vals) || t.def || '';
      else if (t.combine === 'union') value = [...new Set(vals.flatMap((x) => String(x).split(/\n/)))].sort(versions.compare).join('\n');
      else value = vals[0];
    } else if (!installed) value = t.def;
    out[t.output] = value;
  }
  // setup-beam needs both Erlang/OTP and Elixir.
  if (out['elixir-version'] || out['otp-version']) {
    out['elixir-version'] = out['elixir-version'] || '1.18';
    out['otp-version'] = out['otp-version'] || '27';
  }
  // flutter-action takes either a channel or an exact version.
  const fv = out['flutter-version'];
  out['flutter-channel'] = fv ? (/^(stable|beta|master|main)$/.test(fv) ? fv : 'stable') : '';
  if (/^(stable|beta|master|main)$/.test(fv)) out['flutter-version'] = '';
  out['setup-flutter'] = fv ? 'true' : '';
  return out;
}

/** Public, JSON-safe view of a project. */
function publicProject(p) {
  const { dir, config, os, claims, runsOn, ...rest } = p;
  return { ...rest, 'runs-on': runsOn, 'supported-os': os };
}

module.exports = { discover, toolchainPlan, publicProject, IGNORE_DIRS };
