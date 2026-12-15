'use strict';
// Packaging formats that sit next to a language project: container images,
// Helm charts, Debian source packages and nFPM (deb/rpm/apk/archlinux).
const path = require('path');
const fsx = require('../util/fsx');
const { safeName, yamlScalar } = require('./_shared');

const docker = {
  id: 'docker',
  label: 'Container image',
  os: ['linux'],
  passive: true,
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
      setup: [
        {
          name: `check ${engine} daemon`,
          fn: (bb) => {
            try {
              bb.capture(engine, ['info', '--format', '{{.ServerVersion}}']);
            } catch {
              throw new Error(`${engine} is installed but its daemon is not reachable — container images need a Linux runner with a running engine (e.g. ubuntu-latest)`);
            }
          },
        },
      ],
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

module.exports = [docker, helm, debian, nfpm];
