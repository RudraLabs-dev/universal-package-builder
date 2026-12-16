'use strict';
// Dependency caches for the package managers that the setup actions do not cache: npm, pnpm,
// Yarn, Bun, pip, uv, Cargo, NuGet, Bundler, Composer, pub and Hex. (setup-java caches Maven,
// Gradle and sbt, setup-go caches Go.)
//
// The detect pass works out which of these tools the projects about to be built use, a folder
// for each tool's downloads, the variables that point the tool there, and a key made from the
// projects' manifests and lockfiles. The composite action restores the folders with actions/cache
// before the build, the build sets the variables for each project, and the folders are saved
// after a build that worked. Only downloads are cached, never build output: every package is
// still built from a clean checkout.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fsx = require('./util/fsx');

// Bump to start every cache afresh.
const KEY_VERSION = '1';

// Per tool:
//   env    the variables that move its cache (all of them get the same folder); none for Cargo
//          and Hex, whose downloads are cached where they are
//   files  manifests and lockfiles in the project's folder that decide what it downloads
//   up     lockfiles (one alternative list per entry) that may sit in a folder above the project,
//          such as the root of a workspace; the nearest one counts
const TOOLS = {
  npm: { env: ['npm_config_cache'], files: ['package.json'], up: [['package-lock.json', 'npm-shrinkwrap.json']] },
  // pnpm 9 and 10 read npm_config_store_dir, later versions pnpm_config_store_dir.
  pnpm: { env: ['npm_config_store_dir', 'pnpm_config_store_dir'], files: ['package.json'], up: [['pnpm-lock.yaml']] },
  yarn: { env: ['YARN_CACHE_FOLDER'], files: ['package.json'], up: [['yarn.lock']] },
  // Yarn 2+ keeps its shared cache in <globalFolder>/cache. Its cacheFolder is left alone, so a
  // committed .yarn/cache (zero-installs) keeps working.
  'yarn-berry': { env: ['YARN_GLOBAL_FOLDER'], files: ['package.json'], up: [['yarn.lock']] },
  bun: { env: ['BUN_INSTALL_CACHE_DIR'], files: ['package.json'], up: [['bun.lock', 'bun.lockb']] },
  pip: { env: ['PIP_CACHE_DIR'], files: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements*.txt', 'poetry.lock', 'pdm.lock'], up: [] },
  uv: { env: ['UV_CACHE_DIR'], files: ['pyproject.toml'], up: [['uv.lock']] },
  cargo: { env: [], files: ['Cargo.toml'], up: [['Cargo.lock']] },
  nuget: {
    env: ['NUGET_PACKAGES'],
    files: ['packages.lock.json', '*.csproj', '*.fsproj', '*.vbproj', '*.sln', '*.slnx'],
    up: [['Directory.Packages.props'], ['Directory.Build.props'], ['global.json']],
  },
  bundler: { env: ['BUNDLE_PATH'], files: ['Gemfile', 'Gemfile.lock', 'gems.rb', 'gems.locked', '*.gemspec'], up: [] },
  composer: { env: ['COMPOSER_CACHE_DIR'], files: ['composer.json', 'composer.lock'], up: [] },
  pub: { env: ['PUB_CACHE'], files: ['pubspec.yaml'], up: [['pubspec.lock']] },
  hex: { env: [], files: ['mix.exs'], up: [['mix.lock']] },
};

/** The cached tools a project uses. */
function toolsOf(p) {
  const m = p.meta || {};
  switch (p.ecosystem) {
    case 'node':
      return [m.pm === 'yarn' ? (m.berry ? 'yarn-berry' : 'yarn') : ['pnpm', 'bun'].includes(m.pm) ? m.pm : 'npm'];
    case 'python':
      return [m.frontend === 'uv' ? 'uv' : 'pip'];
    case 'rust':
      return ['cargo'];
    case 'dotnet':
      return ['nuget'];
    case 'ruby':
      return m.bundler ? ['bundler'] : [];
    case 'php':
      return ['composer'];
    case 'dart':
      return ['pub'];
    case 'elixir':
      return ['hex'];
    default:
      return [];
  }
}

const homeDir = (environ) => (process.platform === 'win32' ? environ.USERPROFILE : environ.HOME) || os.homedir();

/** Folders for downloads that are cached where the tool keeps them, not moved. */
function inPlaceDirs(tool, environ) {
  if (tool === 'cargo') {
    const home = path.resolve((environ.CARGO_HOME || '').trim() || path.join(homeDir(environ), '.cargo'));
    return [path.join(home, 'registry', 'index'), path.join(home, 'registry', 'cache'), path.join(home, 'git', 'db')];
  }
  if (tool === 'hex') {
    // Hex's cache_home: HEX_HOME, else the XDG cache folder with MIX_XDG, else ~/.hex.
    const xdg = ['1', 'true'].includes((environ.MIX_XDG || '').trim());
    const home = (environ.HEX_HOME || '').trim() || (xdg ? path.join((environ.XDG_CACHE_HOME || '').trim() || path.join(homeDir(environ), '.cache'), 'hex') : path.join(homeDir(environ), '.hex'));
    return [path.join(path.resolve(home), 'packages')];
  }
  return [];
}

/**
 * The runner's operating system and release, so that a cache made on ubuntu-22.04 is not
 * restored on ubuntu-24.04: wheels pip built and gems Bundler compiled are tied to the system's
 * libraries. Linux reads /etc/os-release, which is the container's own in a container job.
 */
function osTag() {
  let tag = process.platform;
  if (process.platform === 'linux') {
    const rel = fsx.readText('/etc/os-release') || '';
    const field = (k) => ((rel.match(new RegExp(`^${k}=["']?([^"'\\r\\n]*)`, 'm')) || [])[1] || '').trim();
    if (field('ID')) tag = `${field('ID')}${field('VERSION_ID')}`;
  } else if (process.platform === 'darwin') tag = `darwin${os.release().split('.')[0]}`;
  else if (process.platform === 'win32') tag = `win${os.release().split('.')[2] || os.release()}`;
  return tag.toLowerCase().replace(/[^a-z0-9.]+/g, '') || 'unknown';
}

function matchTop(dir, pattern) {
  if (!pattern.includes('*')) return fsx.isFile(path.join(dir, pattern)) ? [pattern] : [];
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return fsx
    .listDir(dir)
    .filter((e) => e.isFile() && re.test(e.name))
    .map((e) => e.name)
    .sort();
}

const fileHash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/**
 * The cache for the projects about to be built, or null when none of them uses a cached tool:
 *   tools       the cached tools, sorted
 *   vars        {tool: {VAR: folder}}: the variables the build sets for the projects of each tool
 *   paths       the folders to restore and save
 *   key         upb-<v>-<os>-<arch>-<release>-<tools>-<hash of the projects' manifests and lockfiles>
 *   restoreKey  the key without the hash: the latest cache of the same tools on the same system
 * opts.root is the folder that was scanned: lockfiles are looked for up to it (up to the workspace
 * when it is inside the workspace). opts.environ is the job's environment (process.env): a folder
 * it already sets for a tool is the one cached, made absolute and set for the build all the same,
 * so that a later setup step cannot move it. opts.osTag replaces the system's release (tests).
 */
function cachePlan(projects, env, opts = {}) {
  const environ = opts.environ || process.env;
  const used = new Map(); // tool -> projects
  for (const p of projects) for (const t of toolsOf(p)) used.set(t, [...(used.get(t) || []), p]);
  if (!used.size) return null;

  const root = opts.root ? path.resolve(opts.root) : null;
  const stop = root && env.workspace && fsx.isInside(root, env.workspace) ? path.resolve(env.workspace) : root;
  const base = path.join((environ.RUNNER_TEMP || '').trim() || os.tmpdir(), 'upb-cache');
  const tools = [...used.keys()].sort();
  const vars = {};
  const paths = new Set();
  const hash = crypto.createHash('sha256');
  for (const t of tools) {
    const def = TOOLS[t];
    for (const d of inPlaceDirs(t, environ)) paths.add(d);
    if (def.env.length) {
      const chosen = def.env.map((n) => (environ[n] || '').trim()).find(Boolean);
      const dir = chosen ? path.resolve(chosen) : path.join(base, t);
      vars[t] = Object.fromEntries(def.env.map((n) => [n, dir]));
      paths.add(dir);
    }
    for (const p of used.get(t).slice().sort((a, b) => a.id.localeCompare(b.id))) {
      hash.update(`${t} ${p.id}\n`);
      const files = def.files.flatMap((pattern) => matchTop(p.dir, pattern).map((f) => path.join(p.dir, f)));
      for (const names of def.up) {
        const found = stop && fsx.isInside(p.dir, stop) ? fsx.findUp(p.dir, stop, names) : names.map((n) => path.join(p.dir, n)).find((f) => fsx.isFile(f));
        if (found && fsx.isFile(found)) files.push(found);
      }
      for (const f of files) hash.update(`${fsx.toPosix(path.relative(p.dir, f))}\0${fileHash(f)}\n`);
    }
  }
  const prefix = `upb-${KEY_VERSION}-${env.os}-${env.arch}-${opts.osTag || osTag()}-${tools.join('+')}-`;
  return { tools, vars, paths: [...paths], key: prefix + hash.digest('hex').slice(0, 40), restoreKey: prefix };
}

/** The variables one project's tools need, from the plan's vars. */
function envFor(p, vars) {
  const out = {};
  for (const t of toolsOf(p)) Object.assign(out, (vars && vars[t]) || {});
  return out;
}

/**
 * Commands that shrink a cache before it is saved. uv keeps unpacked copies of every wheel it
 * downloads; `uv cache prune --ci` drops those and keeps the wheels it built from source, which
 * is what uv recommends for CI caches (setup-uv does the same).
 */
function pruneCommands(vars) {
  const out = [];
  if (vars && vars.uv && vars.uv.UV_CACHE_DIR) out.push({ tool: 'uv', cmd: ['uv', 'cache', 'prune', '--ci'], env: { UV_CACHE_DIR: vars.uv.UV_CACHE_DIR } });
  return out;
}

module.exports = { cachePlan, envFor, pruneCommands, toolsOf, osTag, TOOLS, KEY_VERSION };
