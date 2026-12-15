'use strict';
// Rust / Cargo: release binaries for every [[bin]] target and .crate files for publishable libraries.
const path = require('path');
const fsx = require('../util/fsx');

module.exports = {
  id: 'rust',
  label: 'Rust (Cargo)',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('Cargo.toml'),

  detect(ctx) {
    const cargo = ctx.toml('Cargo.toml') || {};
    if (!cargo.package && !cargo.workspace) return null;
    const tc = ctx.toml('rust-toolchain.toml')?.toolchain?.channel || (ctx.read('rust-toolchain') || '').trim().split(/\r?\n/)[0] || ctx.toolVersions().rust || null;
    const version = cargo.package?.version;
    return {
      name: cargo.package?.name || path.basename(ctx.dir),
      version: typeof version === 'string' ? version : null,
      claims: true,
      toolchain: { rust: tc || null },
      meta: { workspace: !!cargo.workspace, locked: ctx.has('Cargo.lock') || !!ctx.findUp(['Cargo.lock']) },
    };
  },

  requires: () => [['cargo']],

  plan(p, b) {
    const ws = p.meta.workspace ? ['--workspace'] : [];
    const locked = p.meta.locked ? ['--locked'] : [];
    return {
      setup: [],
      install: [['cargo', 'fetch', ...locked]],
      build: [['cargo', 'build', '--release', ...ws, ...locked]],
      test: [['cargo', 'test', '--release', ...ws, ...locked]],
      package: [
        {
          name: 'collect binaries and crates',
          fn: (bb) => {
            const meta = JSON.parse(bb.capture('cargo', ['metadata', '--no-deps', '--format-version', '1']));
            const members = new Set(meta.workspace_members);
            const targetDir = path.join(meta.target_directory, 'release');
            const crates = [];
            for (const pkg of meta.packages.filter((x) => members.has(x.id))) {
              for (const t of pkg.targets.filter((x) => x.kind.includes('bin'))) {
                const exe = path.join(targetDir, t.name + (bb.isWin ? '.exe' : ''));
                if (fsx.isFile(exe)) fsx.copyInto(exe, bb.outDir);
              }
              const isLib = pkg.targets.some((x) => x.kind.some((k) => /lib/.test(k)));
              const publishable = !(Array.isArray(pkg.publish) && pkg.publish.length === 0);
              if (isLib && publishable) crates.push(pkg.name);
            }
            for (const name of crates) {
              // Best effort: path dependencies without a version cannot be packaged.
              const ok = bb.run(['cargo', 'package', '-p', name, '--no-verify', '--allow-dirty', ...locked], { optional: true });
              if (ok) {
                const dir = path.join(meta.target_directory, 'package');
                for (const e of fsx.listDir(dir)) if (e.isFile() && e.name.startsWith(`${name}-`) && e.name.endsWith('.crate')) fsx.copyInto(path.join(dir, e.name), bb.outDir);
              }
            }
          },
        },
      ],
      artifacts: [],
    };
  },
};
