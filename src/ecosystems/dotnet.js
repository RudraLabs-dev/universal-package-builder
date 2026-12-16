'use strict';
// .NET (C#, F#, VB): restore -> build -> pack (.nupkg) for a solution or project.
const path = require('path');
const fsx = require('../util/fsx');
const v = require('../util/versions');

const PROJ = /\.(cs|fs|vb)proj$/;
const SLN = /\.slnx?$/;

module.exports = {
  id: 'dotnet',
  label: '.NET',
  os: ['linux', 'macos', 'windows'],
  stampsVersion: true,
  match: (names) => [...names].some((n) => SLN.test(n) || PROJ.test(n)),

  detect(ctx) {
    const names = [...ctx.names];
    const slns = names.filter((n) => SLN.test(n)).sort();
    const projs = names.filter((n) => PROJ.test(n)).sort();
    const base = path.basename(ctx.dir).toLowerCase();
    const entry = slns.find((s) => s.toLowerCase().startsWith(base)) || slns[0] || projs[0];

    // Collect target frameworks of every project the entry covers.
    const projFiles = slns.length
      ? fsx.walkFiles(ctx.dir, { maxDepth: 5, ignoreDir: (n) => n.startsWith('.') || ['bin', 'obj', 'node_modules', 'packages'].includes(n) }).filter((f) => PROJ.test(f)).map((f) => path.join(ctx.dir, f))
      : projs.map((f) => path.join(ctx.dir, f));
    const tfms = new Set();
    for (const f of projFiles) {
      const txt = fsx.readText(f) || '';
      for (const m of txt.matchAll(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/g)) m[1].split(';').forEach((t) => t.trim() && tfms.add(t.trim()));
    }
    const sdks = new Set();
    for (const t of tfms) {
      const m = t.match(/^net(?:coreapp)?(\d+)\.(\d+)/);
      if (m && Number(m[1]) >= 2) sdks.add(`${m[1]}.${m[2]}.x`);
    }
    const globalJson = ctx.findUp(['global.json']);
    const pinned = globalJson ? fsx.readJson(globalJson)?.sdk?.version : null;
    const windowsOnly = [...tfms].some((t) => /^net\d{2,3}$/.test(t) || /-windows/.test(t));
    const sdkList = pinned ? [pinned, ...[...sdks].filter((s) => !s.startsWith(pinned.split('.').slice(0, 2).join('.')))] : [...sdks];

    return {
      name: path.basename(entry).replace(/\.(slnx?|\w+proj)$/, ''),
      version: null,
      claims: slns.length > 0,
      runsOn: windowsOnly ? 'windows-latest' : null,
      toolchain: { dotnet: sdkList.length ? sdkList.sort(v.compare).join('\n') : null },
      meta: { entry, targetFrameworks: [...tfms], windowsOnly },
    };
  },

  requires: () => [['dotnet']],

  plan(p, b) {
    const e = p.meta.entry;
    return {
      env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' },
      setup: [],
      install: [['dotnet', 'restore', e]],
      build: [['dotnet', 'build', e, '-c', 'Release', '--no-restore']],
      test: [['dotnet', 'test', e, '-c', 'Release', '--no-build']],
      package: [['dotnet', 'pack', e, '-c', 'Release', '--no-build', '-o', b.outDir, ...(b.version ? [`-p:PackageVersion=${b.version}`] : [])]],
      artifacts: [],
    };
  },
};
