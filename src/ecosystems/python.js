'use strict';
// Python: any PEP 517 backend (setuptools, hatchling, poetry-core, pdm, flit, maturin...)
// built through `uv build` or `python -m build` -> sdist + wheel.
const fs = require('fs');
const os = require('os');
const path = require('path');
const fsx = require('../util/fsx');
const v = require('../util/versions');

/** A private venv for build tooling: avoids PEP 668 "externally managed" system Pythons. */
function toolPython(b) {
  if (b.state.python) return b.state.python;
  const base = b.has('python') ? 'python' : b.has('python3') ? 'python3' : null;
  if (!base) throw new Error('python was not found on PATH');
  const venv = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'upb-python-venv');
  const exe = path.join(venv, b.isWin ? 'Scripts/python.exe' : 'bin/python');
  try {
    if (!fsx.isFile(exe)) b.run([base, '-m', 'venv', venv]);
    b.run([exe, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--upgrade', 'pip', 'build']);
    b.state.python = exe;
  } catch (e) {
    b.log.warn(`could not create a build venv (${e.message}); falling back to ${base}`);
    fs.rmSync(venv, { recursive: true, force: true });
    b.run([base, '-m', 'pip', 'install', '--quiet', '--upgrade', 'build'], { env: { PIP_BREAK_SYSTEM_PACKAGES: '1' } });
    b.state.python = base;
  }
  return b.state.python;
}

module.exports = {
  id: 'python',
  label: 'Python',
  os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('pyproject.toml') || names.has('setup.py') || names.has('setup.cfg'),

  detect(ctx) {
    const py = ctx.toml('pyproject.toml') || {};
    const tool = py.tool || {};
    const setupCfg = ctx.read('setup.cfg') || '';
    const isPackage = py.project || tool.poetry || py['build-system'] || ctx.has('setup.py') || /^\[metadata\]/m.test(setupCfg);
    if (!isPackage) return null; // e.g. a pyproject.toml that only configures ruff/black

    const frontend = ctx.findUp(['uv.lock']) || tool.uv ? 'uv' : tool.poetry || ctx.has('poetry.lock') ? 'poetry' : tool.pdm || ctx.has('pdm.lock') ? 'pdm' : tool.hatch ? 'hatch' : 'pip';
    const tv = ctx.toolVersions();
    const python =
      ctx.versionFile(['.python-version']) ||
      tv.python ||
      v.pythonFromSpec(py.project?.['requires-python'] || tool.poetry?.dependencies?.python || (setupCfg.match(/python_requires\s*=\s*(.+)/) || [])[1]);

    const res = {
      name: py.project?.name || tool.poetry?.name || (setupCfg.match(/^name\s*=\s*(.+)$/m) || [])[1] || path.basename(ctx.dir),
      version: py.project?.version || tool.poetry?.version || null,
      claims: !!tool.uv?.workspace,
      toolchain: { python: python || null, uv: frontend === 'uv' ? 'latest' : null },
      meta: {
        frontend,
        backend: py['build-system']?.['build-backend'] || (ctx.has('setup.py') ? 'setuptools (setup.py)' : null),
        workspace: !!tool.uv?.workspace,
        hasTests: ctx.has('tests') || ctx.has('test') || !!tool.pytest,
      },
    };
    if (tool.poetry && tool.poetry['package-mode'] === false) res.skip = 'Poetry project with package-mode = false (application, nothing to package)';
    return res;
  },

  requires: (p) => [p.meta.frontend === 'uv' ? ['uv'] : ['python', 'python3']],

  plan(p, b) {
    const plan = { setup: [], install: [], build: [], test: [], package: [], artifacts: [] };
    if (p.meta.frontend === 'uv') {
      plan.package.push(['uv', 'build', ...(p.meta.workspace ? ['--all-packages'] : []), '--out-dir', b.outDir]);
      if (p.meta.hasTests) plan.test.push(['uv', 'run', '--with', 'pytest', 'pytest']);
      return plan;
    }
    plan.package.push({ name: 'python -m build (sdist + wheel)', fn: (bb) => bb.run([toolPython(bb), '-m', 'build', '--outdir', bb.outDir, bb.dir]) });
    if (p.meta.hasTests) {
      plan.test.push({
        name: 'pytest',
        fn: (bb) => {
          const py = toolPython(bb);
          bb.run([py, '-m', 'pip', 'install', '--quiet', '-e', '.', 'pytest']);
          bb.run([py, '-m', 'pytest']);
        },
      });
    }
    return plan;
  },
};
