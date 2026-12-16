'use strict';
// Go modules: every `package main` becomes a binary (optionally cross-compiled);
// projects with a GoReleaser config are built with GoReleaser when it is installed.
const path = require('path');

module.exports = {
  id: 'go',
  label: 'Go',
  os: ['linux', 'macos', 'windows'],
  stampsVersion: true,
  match: (names) => names.has('go.mod'),

  detect(ctx) {
    const mod = ctx.read('go.mod') || '';
    const module = (mod.match(/^module\s+(\S+)/m) || [])[1] || path.basename(ctx.dir);
    const goDirective = (mod.match(/^go\s+(\d+\.\d+(?:\.\d+)?)/m) || [])[1];
    const toolchain = (mod.match(/^toolchain\s+go(\d+\.\d+(?:\.\d+)?)/m) || [])[1];
    const goreleaser = ['.goreleaser.yml', '.goreleaser.yaml', 'goreleaser.yml', 'goreleaser.yaml'].find((f) => ctx.has(f)) || null;
    return {
      name: module.split('/').filter((s) => !/^v\d+$/.test(s)).pop(),
      version: null,
      claims: false, // nested go.mod files are independent modules
      toolchain: { go: toolchain || goDirective || 'stable' },
      meta: { module, goreleaser, workspace: ctx.has('go.work') },
    };
  },

  requires: () => [['go']],

  plan(p, b) {
    const plan = { setup: [], install: [['go', 'mod', 'download']], build: [], test: [['go', 'test', './...']], package: [], artifacts: [] };
    if (p.meta.goreleaser && b.has('goreleaser') && !b.inputs.goTargets.length) {
      plan.build.push(['goreleaser', 'build', '--snapshot', '--clean']);
      plan.artifacts.push('dist/**/*', '!dist/{artifacts,metadata,config}.{json,yaml}');
      return plan;
    }
    if (p.meta.goreleaser) b.log.notice(`${p.id}: GoReleaser config found but goreleaser is not installed — using plain 'go build'`);

    plan.build.push({
      name: 'go build (all main packages)',
      fn: (bb) => {
        const listing = bb.capture('go', ['list', '-f', '{{.Name}}|{{.ImportPath}}', './...']);
        const mains = listing
          .split(/\r?\n/)
          .map((l) => l.trim().split('|'))
          .filter(([name]) => name === 'main')
          .map(([, imp]) => imp);
        if (!mains.length) {
          bb.run(['go', 'build', './...']);
          bb.log.notice(`${p.id}: library module (no 'package main') — compiled, nothing to package (Go modules ship as source)`);
          return;
        }
        const native = `${bb.capture('go', ['env', 'GOOS']).trim()}/${bb.capture('go', ['env', 'GOARCH']).trim()}`;
        const targets = bb.inputs.goTargets.length ? bb.inputs.goTargets : [native];
        const version = bb.version || 'dev';
        for (const t of targets) {
          const [goos, goarch] = t.split('/');
          for (const imp of mains) {
            const segs = imp.split('/').filter((s) => !/^v\d+$/.test(s));
            const bin = segs[segs.length - 1];
            const suffix = targets.length > 1 || t !== native ? `_${goos}_${goarch}` : '';
            const out = path.join(bb.outDir, `${bin}${suffix}${goos === 'windows' ? '.exe' : ''}`);
            bb.run(['go', 'build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, imp], {
              env: { GOOS: goos, GOARCH: goarch, ...(t !== native ? { CGO_ENABLED: '0' } : {}) },
            });
          }
        }
      },
    });
    return plan;
  },
};
