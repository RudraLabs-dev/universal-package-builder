'use strict';
// Native C/C++ builds: CMake (+CPack), GNU Autotools and plain Makefiles.
const os = require('os');
const path = require('path');
const { safeName, tarDir } = require('./_shared');

const CMAKE_DIR = '.upb-cmake';
const jobs = () => String(Math.max(1, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 1));

const cmake = {
  id: 'cmake',
  label: 'CMake (C/C++)',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('CMakeLists.txt'),
  detect(ctx) {
    const txt = ctx.read('CMakeLists.txt') || '';
    const proj = txt.match(/^\s*project\s*\(\s*([\w.+-]+)([^)]*)\)/im);
    if (!proj) return null; // a sub-directory CMakeLists.txt, not a top-level project
    return {
      name: proj[1],
      version: (proj[2].match(/VERSION\s+([\d.]+)/i) || [])[1] || null,
      claims: true,
      toolchain: {},
      meta: { cpack: /^\s*include\s*\(\s*CPack\s*\)/im.test(txt), install: /^\s*install\s*\(/im.test(txt), tests: /^\s*(enable_testing|include\s*\(\s*CTest)\s*\(?/im.test(txt) },
    };
  },
  requires: (p) => [['cmake'], ...(p.meta.cpack ? [['cpack']] : [])],
  plan(p, b) {
    const bd = path.join(b.dir, CMAKE_DIR);
    const plan = {
      setup: [],
      install: [['cmake', '-S', b.dir, '-B', bd, '-DCMAKE_BUILD_TYPE=Release']],
      build: [['cmake', '--build', bd, '--config', 'Release', '--parallel', jobs()]],
      test: p.meta.tests ? [['ctest', '--test-dir', bd, '-C', 'Release', '--output-on-failure']] : [],
      package: [],
      artifacts: [],
    };
    if (p.meta.cpack) {
      plan.package.push({ run: ['cpack', '-C', 'Release'], cwd: bd });
      plan.artifacts.push(`${CMAKE_DIR}/*.{tar.gz,tgz,tar.xz,tar.bz2,tar.zst,zip,7z,deb,rpm,sh,dmg,pkg,msi}`);
    } else if (p.meta.install) {
      plan.package.push({
        name: 'cmake --install + archive',
        fn: (bb) => {
          const stage = path.join(bd, '_stage');
          bb.run(['cmake', '--install', bd, '--config', 'Release', '--prefix', stage]);
          tarDir(bb, stage, path.join(bb.outDir, `${safeName(p.name)}-${p.version || 'dev'}-${bb.env.os}-${bb.env.arch}.tar.gz`));
        },
      });
    } else {
      plan.package.push({ name: 'nothing to package', fn: (bb) => bb.log.notice(`${p.id}: no install() rules and no CPack — add include(CPack) to produce packages`) });
    }
    return plan;
  },
};

const autotools = {
  id: 'autotools',
  label: 'GNU Autotools',
  os: ['linux', 'macos'],
  match: (names) => names.has('configure.ac') || names.has('configure.in'),
  detect(ctx) {
    const ac = ctx.read('configure.ac') || ctx.read('configure.in') || '';
    const init = ac.match(/AC_INIT\(\s*\[?([^\],)]+)\]?\s*,\s*\[?([^\],)]+)\]?/);
    return { name: init ? init[1].trim() : path.basename(ctx.dir), version: init ? init[2].trim() : null, claims: true, toolchain: {}, meta: { configure: ctx.has('configure') } };
  },
  requires: (p) => [['make'], ...(p.meta.configure ? [] : [['autoreconf']])],
  plan(p) {
    return {
      setup: p.meta.configure ? [] : [['autoreconf', '-fi']],
      install: [['sh', './configure']],
      build: [['make', `-j${jobs()}`]],
      test: [['make', 'check']],
      package: [['make', 'dist']],
      artifacts: ['*.tar.{gz,xz,bz2,zst}'],
    };
  },
};

function makeTargets(text) {
  return new Set([...String(text).matchAll(/^([A-Za-z0-9_.\-/]+)\s*:(?!=)/gm)].map((m) => m[1]));
}

const make = {
  id: 'make',
  label: 'Makefile',
  os: ['linux', 'macos'],
  fallback: true, // only when no language ecosystem claims the same directory
  match: (names) => names.has('Makefile') || names.has('makefile') || names.has('GNUmakefile'),
  detect(ctx) {
    const file = ['GNUmakefile', 'makefile', 'Makefile'].find((f) => ctx.has(f));
    const targets = makeTargets(ctx.read(file));
    return { name: path.basename(ctx.dir), version: null, claims: true, toolchain: {}, meta: { file, targets: [...targets] } };
  },
  requires: () => [['make']],
  plan(p) {
    const t = new Set(p.meta.targets);
    const first = (...names) => names.find((n) => t.has(n));
    const build = first('build', 'all');
    const test = first('test', 'check');
    const pkg = first('package', 'dist', 'pkg');
    return {
      setup: [],
      install: [],
      build: [['make', ...(build ? [build] : [])]],
      test: test ? [['make', test]] : [],
      package: pkg ? [['make', pkg]] : [],
      artifacts: ['dist/**/*.{tar.gz,tgz,tar.xz,zip,deb,rpm,apk,whl,jar,gem,nupkg,tgz}', '*.{tar.gz,tgz,tar.xz}'],
    };
  },
};

module.exports = [cmake, autotools, make];
