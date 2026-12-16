#!/usr/bin/env node
'use strict';
// Entry point.  In GitHub Actions inputs come from INPUT_* env vars (set by action.yml);
// locally you can run:  node src/main.js detect --path ../my-repo
//                       node src/main.js build  --path ../my-repo --run-tests
const path = require('path');
const { spawnSync } = require('child_process');
const gha = require('./util/gha');
const fsx = require('./util/fsx');
const { probe } = require('./env');
const { discover, toolchainPlan, publicProject } = require('./detect');
const { buildAll, fmtSize } = require('./build');
const { cachePlan, pruneCommands } = require('./cache');
const { parseFormats } = require('./sbom');
const { publishAll, planPublish, readPublishInputs } = require('./publish');

function applyCliArgs(argv) {
  let mode = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      mode = mode || a;
      continue;
    }
    const [k, inline] = a.slice(2).split('=');
    const next = argv[i + 1];
    const val = inline !== undefined ? inline : next !== undefined && !next.startsWith('--') ? (i++, next) : 'true';
    process.env[`INPUT_${k.replace(/-/g, '_').toUpperCase()}`] = val;
  }
  return mode;
}

function readInputs(env) {
  const ecos = gha.listInput('ecosystems').filter((e) => e !== 'auto');
  return {
    path: path.resolve(env.workspace, gha.input('path', '.')),
    ecosystems: ecos.length ? new Set(ecos) : null,
    exclude: gha.listInput('exclude'),
    projects: gha.listInput('project'),
    maxDepth: parseInt(gha.input('max-depth', '3'), 10),
    runTests: gha.boolInput('run-tests', false),
    outputDir: path.resolve(env.workspace, gha.input('output-dir', '_packages')),
    failFast: gha.boolInput('fail-fast', true),
    goTargets: gha.listInput('go-targets'),
    dockerSave: gha.boolInput('docker-save', false),
    version: gha.input('version', '') || env.tagVersion,
    config: gha.input('config', ''),
    sbom: parseFormats(gha.input('sbom', 'false')),
    depsCache: gha.boolInput('cache', true) ? parseCachePlan(process.env.UPB_CACHE) : parseCachePlan(''),
  };
}

/** The dependency cache the detect pass planned: {tools, vars: {tool: {VAR: folder}}, paths}. */
function parseCachePlan(text) {
  let v = null;
  try {
    v = JSON.parse(text || '{}');
  } catch {
    v = null;
  }
  const list = (x) => (Array.isArray(x) ? x.map(String) : []);
  const vars = v && v.vars && typeof v.vars === 'object' && !Array.isArray(v.vars) ? v.vars : {};
  return { tools: list(v && v.tools), vars, paths: list(v && v.paths) };
}

/** How the restore went, for the log and the summary. */
function cacheStatus(deps) {
  if (!deps.tools.length) return '';
  const hit = process.env.UPB_CACHE_HIT === 'true';
  const matched = (process.env.UPB_CACHE_MATCHED_KEY || '').trim();
  const how = hit ? 'restored' : matched ? 'restored from an older cache; saved again after the build' : 'no cache yet; what the build downloads is saved';
  return `${deps.tools.join(', ')}: ${how}`;
}

/**
 * After a build that worked: shrink what is to be saved, and tell the save step whether there is
 * anything to save (a build that downloads nothing leaves the folders empty or missing).
 */
function finishCache(deps, env) {
  if (!deps.tools.length || process.env.UPB_CACHE_HIT === 'true') return;
  for (const { tool, cmd, env: extra } of pruneCommands(deps.vars)) {
    const exe = env.which(cmd[0]);
    if (!exe) continue;
    const r = spawnSync(exe, cmd.slice(1), { stdio: 'inherit', env: { ...process.env, ...extra } });
    if (r.status !== 0) gha.log.warn(`Could not prune the ${tool} cache (${r.error ? r.error.message : `exit code ${r.status}`}); it is saved as it is`);
  }
  const save = deps.paths.some((d) => fsx.isDir(d) && fsx.listDir(d).length > 0);
  gha.setOutput('cache-save', String(save));
  if (!save) gha.log.info('Dependency cache: the build downloaded nothing, so there is nothing to save');
}

function loadConfig(inputs, env) {
  const candidates = inputs.config
    ? [path.resolve(env.workspace, inputs.config)]
    : [path.join(inputs.path, '.github', 'package-builder.json'), path.join(inputs.path, 'package-builder.json')];
  for (const c of candidates) {
    if (!fsx.isFile(c)) continue;
    const cfg = fsx.readJson(c);
    if (!cfg) throw new Error(`config file ${c} is not valid JSON`);
    gha.log.info(`Using config ${fsx.toPosix(path.relative(env.workspace, c))}`);
    return cfg;
  }
  if (inputs.config) throw new Error(`config file '${inputs.config}' not found`);
  return {};
}

function select(projects, wanted) {
  if (!wanted.length) return projects;
  const sel = projects.filter((p) => wanted.includes(p.id));
  const unknown = wanted.filter((w) => !projects.some((p) => p.id === w));
  if (unknown.length) throw new Error(`unknown project id(s): ${unknown.join(', ')}. Detected: ${projects.map((p) => p.id).join(', ') || 'none'}`);
  return sel;
}

const toolchainText = (p) =>
  Object.entries(p.toolchain)
    .filter(([k, val]) => val && !['uv', 'sbt', 'gradle', 'helm', 'java-distribution'].includes(k))
    .map(([k, val]) => `${k} ${String(val).replace(/\n/g, ', ')}`)
    .join(', ') || 'runner default';

const ecoText = (p) => (p.meta.pm ? `${p.label} (${p.meta.pm})` : p.meta.frontend ? `${p.label} (${p.meta.frontend})` : p.label);

function modeDetail(mode, inputs) {
  if (mode === 'build') return ` · tests ${inputs.runTests ? 'on' : 'off'}${inputs.sbom.length ? ` · SBOM ${inputs.sbom.join(', ')}` : ''}${inputs.version ? ` · version \`${inputs.version}\`` : ''}`;
  if (mode === 'publish') return ` · ${inputs.targets.join(', ')}${inputs.dryRun ? ' · dry run' : ''} · skip-existing ${inputs.skipExisting ? 'on' : 'off'}`;
  return '';
}

function envMarkdown(env, mode, inputs, cached) {
  const tools = Object.entries(env.tools).filter(([, v]) => v).map(([k]) => k);
  return [
    '## 📦 Universal Package Builder',
    '',
    '| | |',
    '|---|---|',
    `| Runner | \`${env.os}/${env.arch}\` · ${env.hosting}${env.runnerName ? ` · ${env.runnerName}` : ''} |`,
    `| Trigger | ${env.event || 'local'} · \`${env.ref || 'n/a'}\`${env.sha ? ` @ \`${env.sha.slice(0, 7)}\`` : ''} |`,
    `| Mode | ${mode}${modeDetail(mode, inputs)} |`,
    `| Tools on PATH | ${tools.map((t) => `\`${t}\``).join(' ') || '—'} |`,
    ...(cached ? [`| Dependency cache | ${cached} |`] : []),
    '',
  ].join('\n');
}

function printDetection(projects, warnings, plan) {
  gha.log.info(`\nDetected ${projects.length} project(s):`);
  for (const p of projects) {
    const note = p.skip ? `  [skip: ${p.skip}]` : '';
    gha.log.info(`  • ${p.id.padEnd(32)} ${ecoText(p).padEnd(26)} ${p.name}${p.version ? `@${p.version}` : ''}  (${toolchainText(p)}; runs-on ${p.runsOn})${note}`);
  }
  for (const w of warnings) gha.log.warn(w);
  const setups = Object.entries(plan).filter(([, v]) => v);
  if (setups.length) gha.log.info(`\nToolchain setup plan: ${setups.map(([k, v]) => `${k}=${String(v).replace(/\n/g, ',')}`).join('  ')}`);
}

async function main() {
  const cliMode = applyCliArgs(process.argv.slice(2));
  const env = probe();
  const mode = (cliMode || gha.input('mode', 'build')).toLowerCase();
  if (!['detect', 'build', 'publish', 'publish-plan'].includes(mode)) throw new Error(`mode must be 'detect', 'build' or 'publish' (got '${mode}')`);

  // ---- publish: no repository scan, only the files in output-dir ----------
  if (mode === 'publish-plan') {
    // (the composite action's first pass in publish mode: which toolchains the publish step needs)
    const plan = await planPublish({ env, inputs: readPublishInputs(env) });
    for (const [k, v] of Object.entries(plan)) gha.setOutput(k, v);
    return;
  }
  if (mode === 'publish') {
    const pinputs = readPublishInputs(env);
    gha.summary(envMarkdown(env, mode, pinputs));
    await publishAll({ env, inputs: pinputs });
    return;
  }

  const inputs = readInputs(env);
  if (!fsx.isDir(inputs.path)) throw new Error(`path '${inputs.path}' does not exist`);
  const config = loadConfig(inputs, env);

  const { projects, warnings } = discover({
    root: inputs.path,
    env,
    maxDepth: inputs.maxDepth,
    ecosystems: inputs.ecosystems,
    exclude: inputs.exclude,
    outputDir: inputs.outputDir,
    config,
  });
  const selected = select(projects, inputs.projects);
  const active = selected.filter((p) => !p.skip);
  const here = active.filter((p) => p.os.includes(env.os));
  const plan = toolchainPlan(here, env);
  // Dependency caches: setup-java and setup-go for the JVM and Go, actions/cache for the rest.
  const cache = gha.boolInput('cache', true);
  const jvm = here.find((p) => ['maven', 'gradle', 'sbt'].includes(p.ecosystem));
  plan['java-cache'] = cache && plan['java-version'] && jvm ? jvm.ecosystem : '';
  plan['go-cache-dependency-path'] = cache
    ? here.filter((p) => p.ecosystem === 'go').map((p) => path.join(p.dir, 'go.sum')).filter((f) => fsx.isFile(f)).map((f) => fsx.toPosix(path.relative(env.workspace, f))).join('\n')
    : '';

  // For the restore and save steps around the build (internal outputs, not the action's).
  const deps = cache && mode === 'detect' ? cachePlan(here, env, { root: inputs.path }) : null;
  if (mode === 'detect') {
    gha.setOutput('cache-key', deps ? deps.key : '');
    gha.setOutput('cache-restore-key', deps ? deps.restoreKey : '');
    gha.setOutput('cache-paths', deps ? deps.paths.join('\n') : '');
    gha.setOutput('cache-plan', deps ? { tools: deps.tools, vars: deps.vars, paths: deps.paths } : {});
  }

  // ---- detection outputs (both modes) --------------------------------------
  const matrix = active.map((p) => ({ id: p.id, ecosystem: p.ecosystem, path: p.path, name: p.name, 'runs-on': p.runsOn }));
  gha.setOutput('projects', selected.map(publicProject));
  gha.setOutput('matrix', matrix);
  gha.setOutput('ecosystems', [...new Set(active.map((p) => p.ecosystem))].join(','));
  gha.setOutput('project-count', String(active.length));
  gha.setOutput('version', inputs.version);
  for (const [k, v] of Object.entries(plan)) gha.setOutput(k, v);
  printDetection(selected, warnings, plan);
  if (deps) gha.log.info(`Dependency cache: ${deps.tools.join(', ')} (key ${deps.key})`);

  if (mode === 'detect') {
    if (!process.env.UPB_SKIP_SUMMARY) {
      // (the composite action sets UPB_SKIP_SUMMARY on its internal detect pass in build mode)
      gha.summary(envMarkdown(env, mode, inputs));
      gha.summary(['### Detected projects', '', '| Project | Ecosystem | Package | Toolchain | Runs on | Notes |', '|---|---|---|---|---|---|', ...selected.map((p) => `| \`${p.id}\` | ${ecoText(p)} | ${p.name}${p.version ? ` \`${p.version}\`` : ''} | ${toolchainText(p)} | \`${p.runsOn}\` | ${p.skip || ''} |`), ''].join('\n'));
    }
    if (process.env.UPB_JSON || gha.input('json', '') === 'true') console.log(JSON.stringify({ env: { os: env.os, arch: env.arch }, projects: selected.map(publicProject), matrix, toolchains: plan }, null, 2));
    return;
  }

  // ---- build ----------------------------------------------------------------
  if (!active.length) gha.log.warn('No buildable project found. Check `path`, `max-depth`, `ecosystems` or `exclude`.');
  const cached = cacheStatus(inputs.depsCache);
  if (cached) gha.log.info(`Dependency cache: ${cached}`);
  const { results, artifacts } = await buildAll(selected, { env, inputs, all: projects });
  const failed = results.filter((r) => r.status === 'failed');
  if (!failed.length) finishCache(inputs.depsCache, env);
  const images = results.flatMap((r) => r.images);
  const single = selected.length === 1 ? `-${selected[0].id.replace(/[^A-Za-z0-9._-]+/g, '-')}` : '';

  gha.setOutput('artifacts', artifacts);
  gha.setOutput('artifact-paths', artifacts.map((a) => path.join(env.workspace, a.file)).join('\n'));
  gha.setOutput('count', String(artifacts.length));
  gha.setOutput('output-dir', inputs.outputDir);
  gha.setOutput('artifact-name', gha.input('artifact-name', '') || `packages-${env.os}-${env.arch}${single}`);
  gha.setOutput('docker-images', images.join('\n'));
  gha.setOutput('failed', failed.map((r) => r.project.id).join(','));

  const icon = { success: '✅', failed: '❌', skipped: '⏭️', 'not-run': '⏸️' };
  const rows = results.map((r) => {
    const p = r.project;
    const pk = r.artifacts.map((a) => `\`${path.basename(a.file)}\` (${fmtSize(a.size)})`).concat(r.images.map((i) => `🐳 \`${i}\``)).join('<br>') || '—';
    const detail = r.status === 'failed' ? `<br><sub>${String(r.error).replace(/\|/g, '\\|').slice(0, 300)}</sub>` : r.reason ? `<br><sub>${r.reason}</sub>` : '';
    return `| \`${p.id}\` | ${ecoText(p)} | ${toolchainText(p)} | ${icon[r.status]} ${r.status}${detail} | ${pk} | ${r.seconds ? `${r.seconds.toFixed(1)}s` : ''} |`;
  });
  gha.summary(envMarkdown(env, mode, inputs, cached));
  gha.summary(['### Build results', '', '| Project | Ecosystem | Toolchain | Result | Packages | Time |', '|---|---|---|---|---|---|', ...rows, ''].join('\n'));

  gha.log.info(`\n${artifacts.length} package file(s) in ${fsx.toPosix(path.relative(env.workspace, inputs.outputDir)) || '.'}; ${failed.length} failed.`);
  if (failed.length) {
    gha.log.error(`Build failed for: ${failed.map((r) => r.project.id).join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  gha.log.error(e.message);
  if (process.env.UPB_DEBUG) console.error(e.stack);
  process.exitCode = 1;
});
