'use strict';
// The dependency cache: which tools are cached, where, under which key, and that the build
// points each project's package manager at its folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { discover } = require('../src/detect');
const { cachePlan, envFor, pruneCommands, toolsOf, osTag, TOOLS } = require('../src/cache');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const env = { os: 'linux', arch: 'x64', workspace: FIX, has: () => false };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upb-cache-'));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const project = (ecosystem, dir, meta = {}, id = `${ecosystem}:.`) => ({ id, ecosystem, dir, meta });

test('cache: the tool each ecosystem uses', () => {
  assert.deepEqual(toolsOf(project('node', '.', { pm: 'npm' })), ['npm']);
  assert.deepEqual(toolsOf(project('node', '.', { pm: 'pnpm' })), ['pnpm']);
  assert.deepEqual(toolsOf(project('node', '.', { pm: 'bun' })), ['bun']);
  assert.deepEqual(toolsOf(project('node', '.', { pm: 'yarn' })), ['yarn']);
  assert.deepEqual(toolsOf(project('node', '.', { pm: 'yarn', berry: true })), ['yarn-berry']);
  assert.deepEqual(toolsOf(project('python', '.', { frontend: 'uv' })), ['uv']);
  for (const frontend of ['pip', 'poetry', 'pdm', 'hatch']) assert.deepEqual(toolsOf(project('python', '.', { frontend })), ['pip']);
  assert.deepEqual(toolsOf(project('rust', '.')), ['cargo']);
  assert.deepEqual(toolsOf(project('dotnet', '.')), ['nuget']);
  assert.deepEqual(toolsOf(project('ruby', '.', { bundler: true })), ['bundler']);
  assert.deepEqual(toolsOf(project('ruby', '.', { bundler: false })), []);
  assert.deepEqual(toolsOf(project('php', '.')), ['composer']);
  assert.deepEqual(toolsOf(project('dart', '.')), ['pub']);
  assert.deepEqual(toolsOf(project('elixir', '.')), ['hex']);
  // setup-java and setup-go cache these; the rest download nothing worth caching
  for (const eco of ['maven', 'gradle', 'sbt', 'go', 'docker', 'helm', 'cmake', 'make', 'debian', 'rpm', 'nfpm', 'swift']) {
    assert.deepEqual(toolsOf(project(eco, '.')), [], eco);
  }
  for (const t of Object.keys(TOOLS)) assert.ok(TOOLS[t].files.length, t);
});

test('cache: plan for the fixtures (folders, variables, key)', () => {
  const temp = tmp();
  const environ = { RUNNER_TEMP: temp, CARGO_HOME: path.join(temp, 'cargo'), HEX_HOME: path.join(temp, 'hex') };
  const { projects } = discover({ root: FIX, env, maxDepth: 1 });
  const plan = cachePlan(projects, env, { root: FIX, environ, osTag: 'testos' });

  // (the ruby-gem fixture has no Gemfile, so Bundler installs nothing for it)
  assert.deepEqual(plan.tools, ['cargo', 'composer', 'hex', 'npm', 'nuget', 'pip', 'pnpm', 'pub']);
  assert.match(plan.key, /^upb-1-linux-x64-testos-cargo\+composer\+hex\+npm\+nuget\+pip\+pnpm\+pub-[0-9a-f]{40}$/);
  assert.equal(plan.restoreKey, plan.key.slice(0, -40));
  assert.ok(!plan.key.includes(','), 'actions/cache keys cannot hold commas');

  const base = path.join(temp, 'upb-cache');
  assert.deepEqual(plan.vars.npm, { npm_config_cache: path.join(base, 'npm') });
  assert.deepEqual(plan.vars.pnpm, { npm_config_store_dir: path.join(base, 'pnpm'), pnpm_config_store_dir: path.join(base, 'pnpm') });
  assert.deepEqual(plan.vars.pip, { PIP_CACHE_DIR: path.join(base, 'pip') });
  assert.deepEqual(plan.vars.nuget, { NUGET_PACKAGES: path.join(base, 'nuget') });
  assert.deepEqual(plan.vars.composer, { COMPOSER_CACHE_DIR: path.join(base, 'composer') });
  assert.deepEqual(plan.vars.pub, { PUB_CACHE: path.join(base, 'pub') });
  // Cargo and Hex are cached where they keep their downloads; nothing is moved
  assert.equal(plan.vars.cargo, undefined);
  assert.equal(plan.vars.hex, undefined);
  for (const d of ['registry/index', 'registry/cache', 'git/db']) assert.ok(plan.paths.includes(path.join(temp, 'cargo', ...d.split('/'))), d);
  assert.ok(plan.paths.includes(path.join(temp, 'hex', 'packages')));
  assert.equal(new Set(plan.paths).size, plan.paths.length);

  // the same inputs give the same key
  assert.equal(cachePlan(projects, env, { root: FIX, environ, osTag: 'testos' }).key, plan.key);
  // another system or release gets a cache of its own
  assert.notEqual(cachePlan(projects, { ...env, arch: 'arm64' }, { root: FIX, environ, osTag: 'testos' }).restoreKey, plan.restoreKey);
  assert.notEqual(cachePlan(projects, env, { root: FIX, environ, osTag: 'otheros' }).restoreKey, plan.restoreKey);

  // nothing to cache: Go and the JVM are cached by their setup actions
  const none = discover({ root: FIX, env, maxDepth: 1 }).projects.filter((p) => ['go', 'maven', 'gradle', 'docker'].includes(p.ecosystem));
  assert.ok(none.length >= 4);
  assert.equal(cachePlan(none, env, { root: FIX, environ, osTag: 'testos' }), null);
});

test('cache: the key follows the manifests and lockfiles, including a workspace lockfile above the project', () => {
  const ws = tmp();
  write(path.join(ws, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  write(path.join(ws, 'pnpm-workspace.yaml'), 'packages: [packages/*]\n');
  write(path.join(ws, 'packages', 'app', 'package.json'), '{"name":"app","version":"1.0.0"}\n');
  write(path.join(ws, 'packages', 'app', 'README.md'), 'hello\n');
  const app = project('node', path.join(ws, 'packages', 'app'), { pm: 'pnpm' }, 'node:packages/app');
  const opts = { root: path.join(ws, 'packages'), environ: { RUNNER_TEMP: ws }, osTag: 't' };
  const key = () => cachePlan([app], { ...env, workspace: ws }, opts).key;

  const k1 = key();
  write(path.join(ws, 'packages', 'app', 'README.md'), 'changed\n');
  assert.equal(key(), k1, 'files that do not decide the downloads leave the key alone');
  write(path.join(ws, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n# changed\n');
  const k2 = key();
  assert.notEqual(k2, k1, 'the workspace lockfile above the scanned folder counts');
  write(path.join(ws, 'packages', 'app', 'package.json'), '{"name":"app","version":"1.0.1"}\n');
  assert.notEqual(key(), k2, 'the manifest counts');

  // outside the workspace only the scanned folder is searched
  const k3 = cachePlan([app], { ...env, workspace: path.join(ws, 'elsewhere') }, opts).key;
  write(path.join(ws, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n# changed again\n');
  assert.equal(cachePlan([app], { ...env, workspace: path.join(ws, 'elsewhere') }, opts).key, k3);

  // each project is part of the key, so matrix jobs that build different projects do not share one
  const lib = project('node', path.join(ws, 'packages', 'app'), { pm: 'pnpm' }, 'node:packages/lib');
  assert.notEqual(cachePlan([lib], { ...env, workspace: ws }, opts).key, key());
});

test('cache: a folder the job already sets is the one cached, and is set for the build too', () => {
  const temp = tmp();
  const environ = { RUNNER_TEMP: temp, PIP_CACHE_DIR: 'pip-here', pnpm_config_store_dir: path.join(temp, 'store'), UV_CACHE_DIR: '  ' };
  const projects = [project('python', FIX, { frontend: 'pip' }), project('node', FIX, { pm: 'pnpm' }, 'node:b'), project('python', FIX, { frontend: 'uv' }, 'python:b')];
  const plan = cachePlan(projects, env, { environ, osTag: 't' });
  assert.deepEqual(plan.vars.pip, { PIP_CACHE_DIR: path.resolve('pip-here') });
  // one folder for both of pnpm's variables
  assert.deepEqual(plan.vars.pnpm, { npm_config_store_dir: path.join(temp, 'store'), pnpm_config_store_dir: path.join(temp, 'store') });
  // a blank variable counts as unset
  assert.deepEqual(plan.vars.uv, { UV_CACHE_DIR: path.join(temp, 'upb-cache', 'uv') });
  assert.ok(plan.paths.includes(path.resolve('pip-here')));
  assert.ok(plan.paths.includes(path.join(temp, 'store')));
});

test('cache: each project gets only its own tools\' variables; uv is pruned before saving', () => {
  const vars = { npm: { npm_config_cache: '/c/npm' }, pnpm: { npm_config_store_dir: '/c/pnpm', pnpm_config_store_dir: '/c/pnpm' }, uv: { UV_CACHE_DIR: '/c/uv' } };
  assert.deepEqual(envFor(project('node', '.', { pm: 'npm' }), vars), { npm_config_cache: '/c/npm' });
  assert.deepEqual(envFor(project('node', '.', { pm: 'pnpm' }), vars), { npm_config_store_dir: '/c/pnpm', pnpm_config_store_dir: '/c/pnpm' });
  assert.deepEqual(envFor(project('go', '.'), vars), {});
  assert.deepEqual(envFor(project('node', '.', { pm: 'npm' }), undefined), {});
  assert.deepEqual(pruneCommands(vars), [{ tool: 'uv', cmd: ['uv', 'cache', 'prune', '--ci'], env: { UV_CACHE_DIR: '/c/uv' } }]);
  assert.deepEqual(pruneCommands({ npm: vars.npm }), []);
  const gems = tmp();
  write(path.join(gems, 'Gemfile'), "source 'https://rubygems.org'\n");
  const ruby = cachePlan([project('ruby', gems, { bundler: true })], env, { environ: { RUNNER_TEMP: gems }, osTag: 't' });
  assert.deepEqual(ruby.vars, { bundler: { BUNDLE_PATH: path.join(gems, 'upb-cache', 'bundler') } });
  assert.match(osTag(), /^[a-z0-9.]+$/);
});

/** Run the builder like the composite action does and read back what it wrote to GITHUB_OUTPUT. */
function runMain(stage, dir, vars) {
  const out = path.join(tmp(), 'output');
  fs.writeFileSync(out, '');
  const childEnv = { ...process.env };
  for (const k of Object.keys(childEnv)) if (/^(INPUT_|UPB_|GITHUB_|RUNNER_TEMP$|npm_config_|pnpm_config_)/i.test(k)) delete childEnv[k];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'main.js'), stage], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...childEnv, GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: out, INPUT_PATH: '.', INPUT_OUTPUT_DIR: '_packages', ...vars },
  });
  const outputs = {};
  const lines = fs.readFileSync(out, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([\w-]+)<<(\S+)$/);
    if (!m) continue;
    const value = [];
    while (lines[++i] !== m[2]) value.push(lines[i]);
    outputs[m[1]] = value.join('\n');
  }
  return { ...r, outputs };
}

test('cache: detect reports the plan; build points the package manager at the cached folder', () => {
  const dir = tmp();
  write(path.join(dir, 'package.json'), '{"name":"cache-demo","version":"1.2.3"}\n');
  write(path.join(dir, 'package-lock.json'), '{"name":"cache-demo","version":"1.2.3","lockfileVersion":3,"packages":{}}\n');
  // the config file replaces the build so that it only records what it was given
  write(path.join(dir, 'dump.js'), "require('fs').writeFileSync(process.argv[2], JSON.stringify({ cache: process.env.npm_config_cache || null, store: process.env.npm_config_store_dir || null }));\n");
  const steps = (file) => ({ install: [], build: [`node dump.js ${file}`], package: [] });
  write(path.join(dir, 'package-builder.json'), JSON.stringify({ projects: { 'node:.': steps('seen.json') } }));
  const temp = tmp();

  const detect = runMain('detect', dir, { RUNNER_TEMP: temp, INPUT_CACHE: 'true' });
  assert.equal(detect.status, 0, detect.stdout + detect.stderr);
  const { outputs } = detect;
  assert.match(outputs['cache-key'], /^upb-1-(linux|macos|windows)-[a-z0-9]+-[a-z0-9.]+-npm-[0-9a-f]{40}$/);
  assert.equal(outputs['cache-restore-key'], outputs['cache-key'].slice(0, -40));
  const folder = path.join(temp, 'upb-cache', 'npm');
  assert.equal(outputs['cache-paths'], folder);
  assert.deepEqual(JSON.parse(outputs['cache-plan']), { tools: ['npm'], vars: { npm: { npm_config_cache: folder } }, paths: [folder] });
  assert.match(detect.stdout, /Dependency cache: npm \(key upb-1-/);

  const build = runMain('build', dir, { INPUT_CACHE: 'true', UPB_CACHE: outputs['cache-plan'], UPB_CACHE_HIT: 'false', UPB_CACHE_MATCHED_KEY: '' });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  assert.match(build.stdout, /Dependency cache: npm: no cache yet/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8')), { cache: folder, store: null });
  // this build downloaded nothing: nothing to save
  assert.equal(build.outputs['cache-save'], 'false');

  // a build that downloads is saved; one restored from the exact key is not saved again
  write(path.join(folder, '_cacache', 'index'), 'x');
  const older = runMain('build', dir, { INPUT_CACHE: 'true', UPB_CACHE: outputs['cache-plan'], UPB_CACHE_HIT: 'false', UPB_CACHE_MATCHED_KEY: 'upb-1-older' });
  assert.equal(older.status, 0, older.stdout + older.stderr);
  assert.match(older.stdout, /Dependency cache: npm: restored from an older cache/);
  assert.equal(older.outputs['cache-save'], 'true');
  const hit = runMain('build', dir, { INPUT_CACHE: 'true', UPB_CACHE: outputs['cache-plan'], UPB_CACHE_HIT: 'true', UPB_CACHE_MATCHED_KEY: outputs['cache-key'] });
  assert.equal(hit.status, 0, hit.stdout + hit.stderr);
  assert.match(hit.stdout, /Dependency cache: npm: restored\n/);
  assert.equal(hit.outputs['cache-save'], undefined);
  // a failed build saves nothing
  write(path.join(dir, 'package-builder.json'), JSON.stringify({ projects: { 'node:.': { install: [], build: ['node -e "process.exit(3)"'], package: [] } } }));
  const failed = runMain('build', dir, { INPUT_CACHE: 'true', UPB_CACHE: outputs['cache-plan'], UPB_CACHE_HIT: 'false' });
  assert.equal(failed.status, 1);
  assert.equal(failed.outputs['cache-save'], undefined);

  // `cache: false`: no plan, nothing set
  const off = runMain('detect', dir, { RUNNER_TEMP: temp, INPUT_CACHE: 'false' });
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.equal(off.outputs['cache-key'], '');
  assert.equal(off.outputs['cache-paths'], '');
  assert.equal(off.outputs['cache-plan'], '{}');
  write(path.join(dir, 'package-builder.json'), JSON.stringify({ projects: { 'node:.': steps('unset.json') } }));
  const plain = runMain('build', dir, { INPUT_CACHE: 'false', UPB_CACHE: outputs['cache-plan'] });
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.doesNotMatch(plain.stdout, /Dependency cache/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'unset.json'), 'utf8')), { cache: null, store: null });
});
