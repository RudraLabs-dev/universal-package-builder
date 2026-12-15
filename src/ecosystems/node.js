'use strict';
// Node.js / JavaScript / TypeScript: npm, pnpm, yarn (classic + berry), bun.
const path = require('path');
const fsx = require('../util/fsx');
const { matchFiles } = require('../util/glob');
const v = require('../util/versions');
const { safeName, tarDir, yamlList } = require('./_shared');

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
];

function workspaceGlobs(dir, pkg) {
  const yaml = fsx.readText(path.join(dir, 'pnpm-workspace.yaml'));
  if (yaml) return yamlList(yaml, 'packages');
  if (Array.isArray(pkg.workspaces)) return pkg.workspaces;
  if (pkg.workspaces && Array.isArray(pkg.workspaces.packages)) return pkg.workspaces.packages;
  return [];
}

function workspaceDirs(dir, globs) {
  const pos = globs.filter((g) => !g.startsWith('!')).map((g) => `${g.replace(/\/+$/, '')}/package.json`);
  const neg = globs.filter((g) => g.startsWith('!')).map((g) => `${g.replace(/\/+$/, '')}/package.json`);
  return matchFiles(dir, [...pos, ...neg]).map((f) => path.dirname(f));
}

module.exports = {
  id: 'node',
  label: 'Node.js',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('package.json'),

  detect(ctx) {
    const pkg = ctx.json('package.json');
    if (!pkg) return null;

    let pm = null;
    let pmVersion = null;
    if (typeof pkg.packageManager === 'string') {
      const m = pkg.packageManager.match(/^(npm|pnpm|yarn|bun)@([^+]+)/);
      if (m) [, pm, pmVersion] = m;
    }
    const lockPath = ctx.findUp(LOCKFILES.map(([f]) => f));
    const lockPm = lockPath ? LOCKFILES.find(([f]) => f === path.basename(lockPath))[1] : null;
    pm = pm || lockPm || (ctx.has('pnpm-workspace.yaml') ? 'pnpm' : ctx.has('.yarnrc.yml') ? 'yarn' : 'npm');
    // Frozen installs (npm ci, --frozen-lockfile) need the lockfile next to this package.json;
    // a lockfile further up belongs to another (non-workspace) project.
    const lockfile = lockPm === pm && path.dirname(lockPath) === ctx.dir ? lockPath : null;
    const berry = pm === 'yarn' && (!!ctx.findUp(['.yarnrc.yml']) || (pmVersion && Number(pmVersion.split('.')[0]) >= 2));

    const globs = workspaceGlobs(ctx.dir, pkg);
    const tv = ctx.toolVersions();
    const node =
      ctx.versionFile(['.nvmrc', '.node-version']) ||
      tv.nodejs ||
      tv.node ||
      pkg.volta?.node ||
      v.nodeFromEngines(pkg.engines?.node);

    return {
      name: pkg.name || path.basename(ctx.dir),
      version: pkg.version || null,
      claims: globs.length > 0,
      toolchain: { node: node || null },
      meta: {
        pm,
        pmVersion,
        corepack: !!pmVersion,
        berry: !!berry,
        lockfile: lockfile ? fsx.toPosix(path.relative(ctx.root, lockfile)) : null,
        workspaces: globs,
        private: !!pkg.private,
        scripts: Object.keys(pkg.scripts || {}),
      },
    };
  },

  requires: (p) => [['node'], [p.meta.pm, 'corepack', 'npm']],

  plan(p, b) {
    const { pm, berry, lockfile, workspaces, scripts } = p.meta;
    const isWs = workspaces.length > 0;
    const has = (s) => scripts.includes(s);
    const env = { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', COREPACK_ENABLE_STRICT: '0' };
    const plan = { env, setup: [], install: [], build: [], test: [], package: [], artifacts: [] };

    // Package manager shims: corepack honours the exact `packageManager` pin.
    if (pm !== 'npm' && (p.meta.corepack || !b.has(pm))) {
      plan.setup.push(b.has('corepack') ? ['corepack', 'enable'] : ['npm', 'install', '-g', 'corepack', '--no-audit', '--no-fund']);
      if (!b.has('corepack')) plan.setup.push(['corepack', 'enable']);
    }

    const lock = !!lockfile;
    plan.install.push(
      {
        npm: ['npm', lock ? 'ci' : 'install', '--no-audit', '--no-fund'],
        pnpm: ['pnpm', 'install', ...(lock ? ['--frozen-lockfile'] : [])],
        yarn: ['yarn', 'install', ...(lock ? [berry ? '--immutable' : '--frozen-lockfile'] : [])],
        bun: ['bun', 'install', ...(lock ? ['--frozen-lockfile'] : [])],
      }[pm]
    );

    const runScript = (s) => [pm, 'run', s];
    const recursive = (s) =>
      ({
        npm: ['npm', 'run', s, '--workspaces', '--if-present'],
        pnpm: ['pnpm', '-r', '--if-present', 'run', s],
        yarn: berry ? ['yarn', 'workspaces', 'foreach', '-A', '-t', 'run', s] : ['yarn', 'workspaces', 'run', s],
        bun: ['bun', 'run', '--filter', '*', s],
      }[pm]);

    if (has('build')) plan.build.push(runScript('build'));
    else if (isWs) plan.build.push({ run: recursive('build'), optional: pm === 'yarn' && !berry });

    if (has('test')) plan.test.push(runScript('test'));
    else if (isWs) plan.test.push({ run: recursive('test'), optional: pm === 'yarn' && !berry });

    plan.package.push({
      name: 'pack packages',
      fn: (bb) => {
        const dirs = isWs ? workspaceDirs(bb.dir, workspaces) : [bb.dir];
        let packed = 0;
        for (const dir of dirs) {
          const pkg = fsx.readJson(path.join(dir, 'package.json')) || {};
          if (pkg.private) continue;
          const file = path.join(bb.outDir, `${safeName(pkg.name || path.basename(dir))}-${pkg.version || '0.0.0'}.tgz`);
          const cmd = {
            npm: ['npm', 'pack', '--pack-destination', bb.outDir],
            pnpm: ['pnpm', 'pack', '--pack-destination', bb.outDir],
            yarn: berry ? ['yarn', 'pack', '--out', file] : ['yarn', 'pack', '--filename', file],
            bun: ['bun', 'pm', 'pack', '--destination', bb.outDir],
          }[pm];
          bb.run(cmd, { cwd: dir });
          packed++;
        }
        if (packed) return;
        // Private application (SPA, SSR bundle, CLI): ship its build output instead.
        if (!isWs) {
          const outDir = ['dist', 'build', 'out'].map((d) => path.join(bb.dir, d)).find((d) => fsx.isDir(d));
          if (outDir) {
            tarDir(bb, outDir, path.join(bb.outDir, `${safeName(p.name)}-${p.version || bb.shortSha || '0.0.0'}.tar.gz`));
            return;
          }
        }
        bb.log.notice(`${p.id}: every package is private and no dist/ build/ out/ folder exists — nothing to package`);
      },
    });
    return plan;
  },
};
