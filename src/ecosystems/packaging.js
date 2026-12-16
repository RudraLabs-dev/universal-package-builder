'use strict';
// Packaging formats that sit next to a language project: container images,
// Helm charts, Debian source packages, RPM .spec files and nFPM (deb/rpm/apk/archlinux).
const path = require('path');
const fsx = require('../util/fsx');
const { safeName, yamlScalar } = require('./_shared');

/** Setup step that fails early, with a useful message, when the container engine has no daemon. */
function checkEngine(engine, what) {
  return {
    name: `check ${engine} daemon`,
    fn: (bb) => {
      try {
        bb.capture(engine, ['info', '--format', '{{.ServerVersion}}']);
      } catch {
        throw new Error(`${engine} is installed but its daemon is not reachable — ${what} need a Linux runner with a running engine (e.g. ubuntu-latest)`);
      }
    },
  };
}

const docker = {
  id: 'docker',
  label: 'Container image',
  os: ['linux'],
  passive: true,
  stampsVersion: true,
  match: (names) => names.has('Dockerfile') || names.has('Containerfile'),
  detect(ctx) {
    const file = ctx.has('Dockerfile') ? 'Dockerfile' : 'Containerfile';
    const repo = (ctx.env.repository.split('/')[1] || path.basename(ctx.root)).toLowerCase();
    const image = safeName(ctx.rel ? `${repo}-${ctx.rel.replace(/\//g, '-')}` : repo).toLowerCase();
    return { name: image, version: null, claims: false, toolchain: {}, meta: { file, image } };
  },
  requires: () => [['docker', 'podman']],
  plan(p, b) {
    const engine = b.has('docker') ? 'docker' : 'podman';
    const ref = `${p.meta.image}:${b.version || b.shortSha || 'local'}`;
    const labels = [`org.opencontainers.image.title=${p.meta.image}`];
    if (b.env.sha) labels.push(`org.opencontainers.image.revision=${b.env.sha}`);
    if (b.env.repository) labels.push(`org.opencontainers.image.source=${b.env.serverUrl}/${b.env.repository}`);
    if (b.version) labels.push(`org.opencontainers.image.version=${b.version}`);
    const plan = {
      env: { DOCKER_BUILDKIT: '1' },
      install: [],
      setup: [checkEngine(engine, 'container images')],
      build: [[engine, 'build', '-f', p.meta.file, '-t', ref, ...labels.flatMap((l) => ['--label', l]), '.'], { name: 'record image', fn: (bb) => (bb.state.images = [...(bb.state.images || []), ref]) }],
      test: [],
      package: [],
      artifacts: [],
    };
    if (b.inputs.dockerSave) plan.package.push([engine, 'save', '-o', path.join(b.outDir, `${p.meta.image}-${ref.split(':')[1]}.tar`), ref]);
    return plan;
  },
};

const helm = {
  id: 'helm',
  label: 'Helm chart',
  os: ['linux', 'macos', 'windows'],
  passive: true,
  stampsVersion: true,
  match: (names) => names.has('Chart.yaml'),
  detect(ctx) {
    const chart = ctx.read('Chart.yaml') || '';
    return {
      name: yamlScalar(chart, 'name') || path.basename(ctx.dir),
      version: yamlScalar(chart, 'version'),
      claims: true, // charts/ holds sub-charts
      toolchain: { helm: 'latest' },
      meta: { dependencies: /^dependencies:/m.test(chart) },
    };
  },
  requires: () => [['helm']],
  plan(p, b) {
    return {
      setup: p.meta.dependencies ? [['helm', 'dependency', 'build']] : [],
      install: [],
      build: [['helm', 'lint', '.']],
      test: [],
      package: [['helm', 'package', '.', '-d', b.outDir, ...(b.version ? ['--version', b.version] : [])]],
      artifacts: [],
    };
  },
};

const debian = {
  id: 'debian',
  label: 'Debian package',
  os: ['linux'],
  passive: true,
  match: (names) => names.has('debian'),
  detect(ctx) {
    const control = ctx.read('debian/control');
    if (!control || !ctx.has('debian/rules')) return null;
    const changelog = ctx.read('debian/changelog') || '';
    return {
      name: (control.match(/^Source:\s*(\S+)/m) || [])[1] || path.basename(ctx.dir),
      version: (changelog.match(/^\S+\s+\(([^)]+)\)/) || [])[1] || null,
      claims: false,
      toolchain: {},
      meta: {},
    };
  },
  requires: () => [['dpkg-buildpackage']],
  plan(p, b) {
    const sudo = !b.env.isRoot && b.has('sudo') ? ['sudo', '-E'] : [];
    const canApt = b.has('apt-get') && (b.env.isRoot || sudo.length);
    return {
      env: { DEBIAN_FRONTEND: 'noninteractive' },
      // `apt-get build-dep <dir>` reads debian/control directly (apt >= 1.1) and pulls in build-essential.
      setup: canApt
        ? [
            { run: [...sudo, 'apt-get', 'update', '-qq'], optional: true },
            { run: [...sudo, 'apt-get', 'build-dep', '-y', '-qq', b.dir], optional: true },
          ]
        : [],
      install: [],
      build: [['dpkg-buildpackage', '-us', '-uc', '-b']],
      test: [],
      package: [],
      // dpkg-buildpackage writes into the parent directory; only take files from this run.
      artifacts: [{ glob: '../*.{deb,udeb,ddeb}', fresh: true }],
    };
  },
};

const nfpm = {
  id: 'nfpm',
  label: 'nFPM (deb/rpm/apk/archlinux)',
  os: ['linux', 'macos'],
  passive: true,
  stampsVersion: true,
  match: (names) => names.has('nfpm.yaml') || names.has('nfpm.yml'),
  detect(ctx) {
    const file = ctx.has('nfpm.yaml') ? 'nfpm.yaml' : 'nfpm.yml';
    const y = ctx.read(file) || '';
    const version = yamlScalar(y, 'version');
    return { name: yamlScalar(y, 'name') || path.basename(ctx.dir), version: version && !version.includes('$') ? version : null, claims: false, toolchain: {}, meta: { file } };
  },
  requires: () => [['nfpm', 'go']],
  plan(p, b) {
    const packagers = (p.config && p.config.packagers) || ['deb', 'rpm', 'apk'];
    return {
      setup: [
        {
          name: 'ensure nfpm',
          fn: (bb) => {
            if (bb.has('nfpm')) return (bb.state.nfpm = 'nfpm');
            bb.run(['go', 'install', 'github.com/goreleaser/nfpm/v2/cmd/nfpm@latest']);
            const gobin = bb.capture('go', ['env', 'GOBIN']).trim() || path.join(bb.capture('go', ['env', 'GOPATH']).trim().split(path.delimiter)[0], 'bin');
            bb.state.nfpm = path.join(gobin, bb.isWin ? 'nfpm.exe' : 'nfpm');
          },
        },
      ],
      install: [],
      build: [],
      test: [],
      package: packagers.map((pk) => ({
        name: `nfpm package --packager ${pk}`,
        fn: (bb) => bb.run([bb.state.nfpm, 'package', '--config', p.meta.file, '--packager', pk, '--target', bb.outDir + path.sep], { env: { VERSION: process.env.VERSION || bb.version || p.version || '0.0.0' } }),
      })),
      artifacts: [],
    };
  },
};

// Directories that usually hold only packaging files; a .spec inside one is
// built from the sources of the directory above it.
const RPM_PACKAGING_DIRS = new Set(['rpm', 'rpms', 'packaging', 'redhat', 'fedora', 'centos', 'rhel', 'dist', 'contrib', 'pkg', 'spec', 'specs']);
const RPM_SCRIPT = path.join(__dirname, 'rpmbuild.sh');
const DEFAULT_RPM_IMAGE = 'fedora:latest';

/** An RPM spec, not a PyInstaller/other `.spec`: it has Name/Version tags and a build section. */
function isRpmSpec(text) {
  return /^Name\s*:/im.test(text) && /^Version\s*:/im.test(text) && /^%(description|prep|build|install|files)\b/m.test(text);
}
const specTag = (text, tag) => (text.match(new RegExp(`^${tag}\\s*:\\s*(\\S+)`, 'im')) || [])[1] || null;
const literal = (v) => (v && !v.includes('%') ? v : null);

/** Directory Source0 is made from: `source-dir` in the config, else the spec's directory minus packaging-only parents. */
function rpmSourceDir(p) {
  const cfg = p.config || {};
  if (cfg['source-dir']) return path.resolve(p.dir, cfg['source-dir']);
  const parts = p.path && p.path !== '.' ? p.path.split('/') : [];
  let up = 0;
  while (up < parts.length && RPM_PACKAGING_DIRS.has(parts[parts.length - 1 - up].toLowerCase())) up++;
  return up ? path.resolve(p.dir, ...Array(up).fill('..')) : p.dir;
}

const rpm = {
  id: 'rpm',
  label: 'RPM package (.spec)',
  os: ['linux'],
  passive: true,
  match: (names) => [...names].some((n) => n.endsWith('.spec')),
  detect(ctx) {
    const specs = [...ctx.names]
      .filter((n) => n.endsWith('.spec'))
      .sort()
      .map((file) => ({ file, text: ctx.read(file) }))
      .filter((s) => s.text && isRpmSpec(s.text));
    if (!specs.length) return null;
    const { file, text } = specs[0];
    return {
      name: literal(specTag(text, 'Name')) || path.basename(file, '.spec'),
      version: literal(specTag(text, 'Version')),
      claims: false,
      toolchain: {},
      meta: { specs: specs.map((s) => s.file) },
    };
  },
  requires: () => [['docker', 'podman', 'rpmbuild']],
  plan(p, b) {
    const cfg = p.config || {};
    const engine = ['docker', 'podman'].find((t) => b.has(t));
    const rpmHost = b.has('rpmbuild') && (b.has('dnf') || b.has('yum'));
    // A container gives the spec the distribution it was written for; the runner is used when it
    // is RPM-based itself (e.g. a `container: fedora` job) or has rpmbuild but no container engine.
    const native = !cfg.image && b.has('rpmbuild') && (rpmHost || !engine);
    const srcDir = rpmSourceDir(p);
    const exclude = [b.outRoot]
      .filter((d) => d && fsx.isInside(d, srcDir) && path.resolve(d) !== path.resolve(srcDir))
      .map((d) => fsx.toPosix(path.relative(srcDir, d)));
    const defines = Object.entries(cfg.defines || {}).map(([k, v]) => `${k} ${v}`);
    const common = {
      UPB_NOCHECK: b.inputs.runTests ? '0' : '1',
      UPB_DOWNLOAD: cfg['download-sources'] ? '1' : '0',
      UPB_DEFINES: defines.join('\n'),
      UPB_EXCLUDE: exclude.join('\n'),
    };
    const specRel = (spec) => fsx.toPosix(path.relative(srcDir, path.join(p.dir, spec)));
    const step = (spec) => {
      if (native) {
        const sudo = !b.env.isRoot && b.has('sudo') ? 'sudo' : '';
        return {
          name: `rpmbuild ${spec}`,
          run: ['bash', RPM_SCRIPT],
          env: { ...common, UPB_SRC: srcDir, UPB_SPEC: specRel(spec), UPB_OUT: b.outDir, UPB_INSTALL: rpmHost && (b.env.isRoot || sudo) ? '1' : '0', UPB_SUDO: sudo, UPB_NODEPS: rpmHost ? '0' : '1' },
        };
      }
      const env = { ...common, UPB_SRC: '/src', UPB_SPEC: specRel(spec), UPB_OUT: '/out', UPB_INSTALL: '1' };
      // Rootless podman maps the container's root to the runner user; docker needs the files handed back.
      if (engine === 'docker' && typeof process.getuid === 'function') env.UPB_OWNER = `${process.getuid()}:${process.getgid()}`;
      return [
        engine, 'run', '--rm',
        '-v', `${srcDir}:/src:ro`, '-v', `${b.outDir}:/out`, '-v', `${RPM_SCRIPT}:/usr/local/bin/upb-rpmbuild.sh:ro`,
        ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        cfg.image || DEFAULT_RPM_IMAGE, 'bash', '/usr/local/bin/upb-rpmbuild.sh',
      ];
    };
    return {
      setup: native
        ? []
        : [
            engine
              ? checkEngine(engine, 'RPM builds in a container')
              : { name: 'check container engine', fn: () => { throw new Error('`image` is set for this spec, but neither docker nor podman is installed'); } },
          ],
      install: [],
      // %check runs inside rpmbuild; run-tests: false passes --nocheck.
      build: p.meta.specs.map(step),
      test: [],
      package: [],
      artifacts: [],
    };
  },
};

module.exports = [docker, helm, debian, rpm, nfpm];
