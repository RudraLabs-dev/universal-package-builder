'use strict';
// Executes each project's build plan and collects the produced packages.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const fsx = require('./util/fsx');
const { matchFiles } = require('./util/glob');
const { log, group } = require('./util/gha');
const { BY_ID } = require('./ecosystems');
const { envFor: cacheEnvFor } = require('./cache');
const { writeSbom } = require('./sbom');

const PHASES = ['setup', 'install', 'build', 'test', 'package'];
const MARKER = '.package-builder-output';

const isWin = process.platform === 'win32';
const SAFE_ARG = /^[\w\-.,/:=@+%^]+$/;

function quotePosix(a) {
  return SAFE_ARG.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`;
}
function quoteWin(a) {
  return /^[\w\-.,/:=@+\\]+$/.test(a) ? a : `"${String(a).replace(/"/g, '\\"')}"`;
}
const display = (cmd) => (typeof cmd === 'string' ? cmd : cmd.map(quotePosix).join(' '));

function createContext({ p, outDir, env, inputs }) {
  const b = {
    p,
    dir: p.dir,
    outDir,
    outRoot: inputs.outputDir,
    env,
    inputs,
    isWin,
    log,
    version: inputs.version || '',
    shortSha: env.sha ? env.sha.slice(0, 7) : '',
    state: {},
    planEnv: {},
  };

  const envFor = (extra) => {
    const e = { ...process.env, ...b.planEnv, ...(extra || {}) };
    if (b.version) e.PACKAGE_VERSION = b.version;
    return e;
  };
  const pathOf = (e) => e.PATH || e.Path || '';
  const resolve = (file, cwd, e) => (/[\\/]/.test(file) ? (path.isAbsolute(file) ? file : path.resolve(cwd, file)) : env.which(file, pathOf(e)));

  /** Spawn `cmd` (string = shell command, array = argv). Returns true on success. */
  function spawn(cmd, opts, capture) {
    const cwd = opts.cwd || b.dir;
    const e = envFor(opts.env);
    const stdio = capture ? ['ignore', 'pipe', 'inherit'] : 'inherit';
    let res;
    if (!capture) console.log(`\x1b[36m$ ${display(cmd)}\x1b[0m${cwd !== b.dir ? `  (in ${fsx.toPosix(path.relative(b.dir, cwd)) || '.'})` : ''}`);
    if (typeof cmd === 'string') {
      res = spawnSync(cmd, { shell: true, stdio, cwd, env: e, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    } else {
      const [file, ...args] = cmd;
      const exe = resolve(file, cwd, e) || file;
      if (!isWin || /\.exe$/i.test(exe)) res = spawnSync(exe, args, { stdio, cwd, env: e, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
      // .cmd/.bat shims (npm, gradlew.bat, composer...) must go through cmd.exe
      else res = spawnSync([quoteWin(exe), ...args.map(quoteWin)].join(' '), { shell: true, stdio, cwd, env: e, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    }
    const err = res.error ? res.error.message : res.status !== 0 ? (res.signal ? `killed by ${res.signal}` : `exit code ${res.status}`) : null;
    return { ok: !err, err, stdout: res.stdout || '' };
  }

  b.run = (cmd, opts = {}) => {
    const r = spawn(cmd, opts, false);
    if (r.ok) return true;
    if (opts.optional) {
      log.warn(`${p.id}: optional step failed (${r.err}): ${display(cmd)}`);
      return false;
    }
    throw new Error(`command failed (${r.err}): ${display(cmd)}`);
  };
  b.capture = (file, args = [], opts = {}) => {
    const r = spawn([file, ...args], opts, true);
    if (!r.ok) throw new Error(`command failed (${r.err}): ${display([file, ...args])}`);
    return r.stdout;
  };
  b.which = (t) => env.which(t, pathOf(process.env));
  b.has = (t) => !!b.which(t);
  return b;
}

function normalizeStep(step) {
  if (typeof step === 'function') return { fn: step };
  if (typeof step === 'string' || Array.isArray(step)) return { run: step };
  return step;
}

/** User overrides from the config file replace whole phases (strings are shell commands). */
function applyOverrides(plan, cfg) {
  const out = { env: {}, ...plan };
  for (const phase of [...PHASES, 'artifacts']) {
    if (cfg[phase] === undefined) continue;
    out[phase] = [].concat(cfg[phase]);
  }
  out.env = { ...(plan.env || {}), ...(cfg.env || {}) };
  return out;
}

function listFiles(dir) {
  return fsx.isDir(dir) ? fsx.walkFiles(dir).map((f) => path.join(dir, f)) : [];
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function missingTools(eco, p, b) {
  const groups = eco.requires ? eco.requires(p, b) : [];
  return groups.filter((alts) => !alts.some((t) => (t.startsWith('./') || /\.(cmd|bat)$/.test(t) ? fsx.isFile(path.join(p.dir, t)) : b.has(t))));
}

async function buildProject(p, { env, inputs, others = [] }) {
  const eco = BY_ID[p.ecosystem];
  const outDir = path.join(inputs.outputDir, p.ecosystem);
  fsx.mkdirp(outDir);
  const b = createContext({ p, outDir, env, inputs });
  const started = Date.now();
  const before = new Set(listFiles(outDir));

  return group(`📦 ${p.id} — ${p.label} (${p.name}${p.version ? `@${p.version}` : ''})`, async () => {
    try {
      const missing = missingTools(eco, p, b);
      if (missing.length) {
        throw new Error(`required tool not found on PATH: ${missing.map((g) => g.join(' or ')).join(', ')} — keep 'setup-toolchains: true' or install it on the runner`);
      }
      const plan = applyOverrides(eco.plan(p, b), p.config || {});
      // The dependency cache's folders first, so that `env` in the config file still wins.
      b.planEnv = { ...cacheEnvFor(p, inputs.depsCache && inputs.depsCache.vars), ...plan.env };
      for (const phase of PHASES) {
        if (phase === 'test' && !inputs.runTests) continue;
        for (const raw of plan[phase] || []) {
          const step = normalizeStep(raw);
          if (step.fn) {
            console.log(`\x1b[35m▶ ${phase}: ${step.name || 'step'}\x1b[0m`);
            await step.fn(b);
          } else b.run(step.run, step);
        }
      }

      // Collect artifacts declared as globs (relative to the project directory).
      const plain = [];
      for (const a of plan.artifacts || []) {
        if (typeof a === 'string') plain.push(a);
        else {
          const files = matchFiles(p.dir, [a.glob], { skipAbs: [inputs.outputDir] });
          for (const f of files) if (!a.fresh || fsx.stat(f).mtimeMs >= started - 2000) fsx.copyInto(f, outDir);
        }
      }
      if (plain.some((g) => !g.startsWith('!'))) for (const f of matchFiles(p.dir, plain, { skipAbs: [inputs.outputDir] })) fsx.copyInto(f, outDir);

      let produced = listFiles(outDir).filter((f) => !before.has(f));
      // An SBOM for a project that produced something (files, or an image in the engine).
      if (inputs.sbom && inputs.sbom.length && (produced.length || (b.state.images || []).length)) {
        console.log(`\x1b[35m▶ sbom: ${inputs.sbom.join(', ')} (Syft)\x1b[0m`);
        produced = produced.concat(await writeSbom(p, b, { formats: inputs.sbom, others }));
      }
      const artifacts = produced.map((f) => ({
        project: p.id,
        ecosystem: p.ecosystem,
        file: fsx.toPosix(path.relative(env.workspace, f)),
        size: fsx.stat(f).size,
        sha256: sha256(f),
      }));
      if (!artifacts.length) log.info(`ℹ ${p.id}: build succeeded, no package files produced`);
      for (const a of artifacts) console.log(`  ✔ ${a.file} (${fmtSize(a.size)})`);
      return { project: p, status: 'success', artifacts, images: b.state.images || [], seconds: (Date.now() - started) / 1000 };
    } catch (e) {
      log.error(`${p.id}: ${e.message}`);
      return { project: p, status: 'failed', error: e.message, artifacts: [], images: [], seconds: (Date.now() - started) / 1000 };
    }
  });
}

/** Prepare the output directory; only ever wipe a directory this action created. */
function prepareOutputDir(dir, env) {
  if (fsx.isDir(dir)) {
    const owned = fsx.exists(path.join(dir, MARKER));
    const empty = fsx.listDir(dir).length === 0;
    if (owned) {
      for (const e of fsx.listDir(dir)) if (e.name !== MARKER) fs.rmSync(path.join(dir, e.name), { recursive: true, force: true });
    } else if (!empty) {
      log.warn(`output-dir ${dir} already exists and was not created by this action; existing files are kept`);
    }
  }
  if (path.resolve(dir) === path.resolve(env.workspace)) throw new Error('output-dir must not be the workspace root');
  fsx.mkdirp(dir);
  fs.writeFileSync(path.join(dir, MARKER), 'Created by universal-package-builder. Safe to delete.\n');
}

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

/** `all`: every project that was found, also those not selected, so that SBOMs leave nested ones out. */
async function buildAll(projects, { env, inputs, all }) {
  const others = (all || projects).map((o) => o.dir);
  prepareOutputDir(inputs.outputDir, env);
  const results = [];
  let stop = false;
  for (const p of projects) {
    if (stop) results.push({ project: p, status: 'not-run', reason: 'stopped after an earlier failure (fail-fast)', artifacts: [], images: [] });
    else if (p.skip) results.push({ project: p, status: 'skipped', reason: p.skip, artifacts: [], images: [] });
    else if (!p.os.includes(env.os)) results.push({ project: p, status: 'skipped', reason: `not buildable on ${env.os} — run it on '${p.runsOn}'`, artifacts: [], images: [] });
    else {
      const r = await buildProject(p, { env, inputs, others });
      results.push(r);
      if (r.status === 'failed' && inputs.failFast) stop = true;
    }
  }

  // Drop per-ecosystem folders that ended up empty (failed/skipped builds).
  for (const e of fsx.listDir(inputs.outputDir)) {
    const d = path.join(inputs.outputDir, e.name);
    if (e.isDirectory() && fsx.walkFiles(d).length === 0) fs.rmSync(d, { recursive: true, force: true });
  }
  const artifacts = results.flatMap((r) => r.artifacts);
  if (artifacts.length) {
    const lines = artifacts.map((a) => `${a.sha256}  ${fsx.toPosix(path.relative(inputs.outputDir, path.join(env.workspace, a.file)))}`);
    fs.writeFileSync(path.join(inputs.outputDir, 'SHA256SUMS'), lines.join('\n') + '\n');
  }
  return { results, artifacts };
}

module.exports = { buildAll, fmtSize, PHASES };
