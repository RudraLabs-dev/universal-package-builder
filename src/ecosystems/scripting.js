'use strict';
// Ruby gems, PHP Composer packages, Dart/Flutter, Elixir (Mix/Hex) and Swift packages.
const fs = require('fs');
const path = require('path');
const fsx = require('../util/fsx');
const { safeName, tarDir, yamlScalar } = require('./_shared');

const ruby = {
  id: 'ruby',
  label: 'Ruby (gem)',
  os: ['linux', 'macos', 'windows'],
  match: (names) => [...names].some((n) => n.endsWith('.gemspec')) || names.has('Gemfile'),
  detect(ctx) {
    const specs = [...ctx.names].filter((n) => n.endsWith('.gemspec')).sort();
    const gemfile = ctx.read('Gemfile') || '';
    const tv = ctx.toolVersions();
    const rubyV = ctx.versionFile(['.ruby-version']) || tv.ruby || (gemfile.match(/^\s*ruby\s+["']([\d.]+)["']/m) || [])[1] || null;
    const spec = specs[0] ? ctx.read(specs[0]) || '' : '';
    return {
      name: (spec.match(/\.name\s*=\s*["']([^"']+)/) || [])[1] || (specs[0] || '').replace(/\.gemspec$/, '') || path.basename(ctx.dir),
      version: (spec.match(/\.version\s*=\s*["']([^"']+)/) || [])[1] || null,
      claims: true,
      skip: specs.length ? null : 'Ruby application without a *.gemspec — nothing to package',
      toolchain: { ruby: rubyV },
      meta: { gemspecs: specs, bundler: ctx.has('Gemfile'), rspec: ctx.has('spec'), rake: ctx.has('Rakefile') },
    };
  },
  requires: () => [['ruby'], ['gem']],
  plan(p) {
    const m = p.meta;
    return {
      setup: [],
      install: m.bundler ? [['bundle', 'install']] : [],
      build: [],
      test: m.rspec ? [['bundle', 'exec', 'rspec']] : m.rake ? [['bundle', 'exec', 'rake', 'test']] : [],
      package: m.gemspecs.map((s) => ['gem', 'build', s]),
      artifacts: ['*.gem'],
    };
  },
};

const php = {
  id: 'php',
  label: 'PHP (Composer)',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('composer.json'),
  detect(ctx) {
    const c = ctx.json('composer.json');
    if (!c) return null;
    const platform = c.config?.platform?.php;
    const tv = ctx.toolVersions().php;
    const req = c.require?.php || '';
    // Only pin when the constraint is narrow (exact / x.y.* / ~x.y.z); ^ and >= are satisfied by the runner's PHP.
    const narrow = (req.match(/^(?:~|==?)?\s*(\d+\.\d+)(?:\.\*|\.\d+)?$/) || [])[1];
    return {
      name: c.name || path.basename(ctx.dir),
      version: c.version || null,
      claims: true,
      toolchain: { php: platform || tv || narrow || null },
      meta: { type: c.type || 'library', phpunit: !!(c['require-dev']?.['phpunit/phpunit']) },
    };
  },
  requires: () => [['php'], ['composer']],
  plan(p, b) {
    const rt = b.inputs.runTests && p.meta.phpunit;
    const app = p.meta.type === 'project';
    const prodInstall = ['composer', 'install', '--prefer-dist', '--no-progress', '--no-dev', '--optimize-autoloader'];
    const archive = ['composer', 'archive', '--format=zip', `--dir=${b.outDir}`];
    return {
      env: { COMPOSER_NO_INTERACTION: '1' },
      setup: [{ run: ['composer', 'validate', '--no-check-publish', '--no-check-all'], optional: true }],
      install: rt ? [['composer', 'install', '--prefer-dist', '--no-progress']] : app ? [prodInstall] : [],
      build: [],
      test: rt ? [['composer', 'exec', 'phpunit']] : [],
      // Applications ship with production dependencies; libraries ship source only.
      // (`composer archive` ignores .gitignore, so vendor/ is moved aside for libraries.)
      package: app
        ? [...(rt ? [prodInstall] : []), archive]
        : [
            {
              name: 'composer archive (library, without vendor/)',
              fn: (bb) => {
                const vendor = path.join(bb.dir, 'vendor');
                const aside = path.join(path.dirname(bb.dir), `.upb-vendor-${process.pid}-${path.basename(bb.dir)}`);
                const moved = fsx.isDir(vendor);
                if (moved) fs.renameSync(vendor, aside);
                try {
                  bb.run(archive);
                } finally {
                  if (moved) fs.renameSync(aside, vendor);
                }
              },
            },
          ],
      artifacts: [],
    };
  },
};

const FLUTTER_DEFAULT_TARGETS = { linux: ['apk', 'linux', 'web'], macos: ['macos'], windows: ['windows'] };
const FLUTTER_TARGET_DIR = { apk: 'android', appbundle: 'android', linux: 'linux', windows: 'windows', macos: 'macos', web: 'web' };

const dart = {
  id: 'dart',
  label: 'Dart / Flutter',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('pubspec.yaml'),
  detect(ctx) {
    const pub = ctx.read('pubspec.yaml') || '';
    const flutter = /^\s+sdk:\s*flutter\b/m.test(pub);
    const fvm = ctx.json('.fvmrc')?.flutter || ctx.json('.fvm/fvm_config.json')?.flutterSdkVersion || ctx.toolVersions().flutter || null;
    const bins = fsx.listDir(path.join(ctx.dir, 'bin')).filter((e) => e.isFile() && e.name.endsWith('.dart')).map((e) => e.name);
    return {
      name: yamlScalar(pub, 'name') || path.basename(ctx.dir),
      version: yamlScalar(pub, 'version'),
      claims: true, // example/ apps inside a package
      toolchain: flutter ? { flutter: fvm } : { dart: ctx.toolVersions().dart || null },
      meta: {
        flutter,
        app: flutter ? ctx.has('lib') && fsx.isFile(path.join(ctx.dir, 'lib/main.dart')) : bins.length > 0,
        bins,
        platforms: Object.values(FLUTTER_TARGET_DIR).filter((d) => ctx.has(d)),
        publishable: !/^publish_to:\s*['"]?none/m.test(pub),
        tests: ctx.has('test'),
      },
    };
  },
  requires: (p) => [[p.meta.flutter ? 'flutter' : 'dart']],
  plan(p, b) {
    const tool = p.meta.flutter ? 'flutter' : 'dart';
    const plan = { setup: [], install: [[tool, 'pub', 'get']], build: [], test: p.meta.tests ? [[tool, 'test']] : [], package: [], artifacts: [] };
    if (!p.meta.app) {
      if (p.meta.publishable) plan.package.push({ run: [tool, 'pub', 'publish', '--dry-run'], optional: true });
      return plan;
    }
    if (!p.meta.flutter) {
      for (const bin of p.meta.bins) plan.build.push(['dart', 'compile', 'exe', `bin/${bin}`, '-o', path.join(b.outDir, bin.replace(/\.dart$/, '') + (b.isWin ? '.exe' : ''))]);
      return plan;
    }
    const targets = ((p.config || {}).flutterTargets || FLUTTER_DEFAULT_TARGETS[b.env.os] || []).filter((t) => p.meta.platforms.includes(FLUTTER_TARGET_DIR[t] || t));
    for (const t of targets) {
      plan.build.push(['flutter', 'build', t, '--release']);
      const dir = { linux: `build/linux/${b.env.arch === 'arm64' ? 'arm64' : 'x64'}/release/bundle`, windows: 'build/windows/x64/runner/Release', macos: 'build/macos/Build/Products/Release', web: 'build/web' }[t];
      if (dir) plan.package.push({ name: `archive flutter ${t} build`, fn: (bb) => tarDir(bb, path.join(bb.dir, dir), path.join(bb.outDir, `${safeName(p.name)}-${t}-${p.version || 'dev'}.tar.gz`)) });
    }
    plan.artifacts.push('build/app/outputs/flutter-apk/*-release.apk', 'build/app/outputs/bundle/release/*.aab');
    return plan;
  },
};

const elixir = {
  id: 'elixir',
  label: 'Elixir (Mix)',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('mix.exs'),
  detect(ctx) {
    const mix = ctx.read('mix.exs') || '';
    const tv = ctx.toolVersions();
    return {
      name: (mix.match(/app:\s*:(\w+)/) || [])[1] || path.basename(ctx.dir),
      version: (mix.match(/version:\s*"([^"]+)"/) || [])[1] || null,
      claims: true,
      toolchain: { elixir: tv.elixir ? tv.elixir.replace(/-otp-\d+$/, '') : null, otp: tv.erlang || (tv.elixir?.match(/-otp-(\d+)$/) || [])[1] || null },
      meta: { hex: /\bpackage:\s*(package\(\)|\[)/.test(mix), release: /\breleases:\s*\[/.test(mix), tests: ctx.has('test') },
    };
  },
  requires: () => [['mix']],
  plan(p, b) {
    const plan = {
      setup: [['mix', 'local.hex', '--force', '--if-missing'], { run: ['mix', 'local.rebar', '--force', '--if-missing'], optional: true }],
      install: [['mix', 'deps.get']],
      build: [{ run: ['mix', 'compile'], env: { MIX_ENV: 'prod' } }],
      test: p.meta.tests ? [{ run: ['mix', 'test'], env: { MIX_ENV: 'test' } }] : [],
      package: [],
      artifacts: [],
    };
    if (p.meta.hex) plan.package.push(['mix', 'hex.build', '--output', path.join(b.outDir, `${p.name}-${p.version || 'dev'}.tar`)]);
    if (p.meta.release) {
      plan.package.push({ run: ['mix', 'release', '--overwrite'], env: { MIX_ENV: 'prod' } });
      plan.package.push({ name: 'archive release', fn: (bb) => tarDir(bb, path.join(bb.dir, '_build/prod/rel', p.name), path.join(bb.outDir, `${p.name}-${p.version || 'dev'}-${bb.env.os}-${bb.env.arch}.tar.gz`)) });
    }
    return plan;
  },
};

const swift = {
  id: 'swift',
  label: 'Swift Package',
  os: ['linux', 'macos'],
  match: (names) => names.has('Package.swift'),
  detect(ctx) {
    const pkg = ctx.read('Package.swift') || '';
    return {
      name: (pkg.match(/name:\s*"([^"]+)"/) || [])[1] || path.basename(ctx.dir),
      version: null,
      claims: true,
      toolchain: {},
      meta: { executables: [...pkg.matchAll(/\.executable(?:Target)?\(\s*name:\s*"([^"]+)"/g)].map((m) => m[1]), tests: ctx.has('Tests') },
    };
  },
  requires: () => [['swift']],
  plan(p) {
    return {
      setup: [],
      install: [['swift', 'package', 'resolve']],
      build: [['swift', 'build', '-c', 'release']],
      test: p.meta.tests ? [['swift', 'test']] : [],
      package: [
        {
          name: 'collect executables',
          fn: (bb) => {
            const binDir = bb.capture('swift', ['build', '-c', 'release', '--show-bin-path']).trim();
            let products = p.meta.executables;
            try {
              const desc = JSON.parse(bb.capture('swift', ['package', 'describe', '--type', 'json']));
              products = desc.products.filter((x) => x.type && 'executable' in x.type).map((x) => x.name);
            } catch {
              /* older toolchains: fall back to Package.swift parsing */
            }
            for (const name of products) {
              const f = path.join(binDir, name);
              if (fsx.isFile(f)) fsx.copyInto(f, bb.outDir);
            }
            if (!products.length) bb.log.notice(`${p.id}: library package (no executable products) — compiled, nothing to package`);
          },
        },
      ],
      artifacts: [],
    };
  },
};

module.exports = [ruby, php, dart, elixir, swift];
