'use strict';
// mode: publish. Package files are built in JavaScript (test/helpers/packages.js);
// registry clients are stand-ins (test/helpers/fake-cli.js) that log what they
// were asked to do; OIDC exchanges and the GitHub Releases API are served by a
// local mock (test/helpers/mock-server.js). Nothing leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('./helpers/packages');
const mock = require('./helpers/mock-server');
const files = require('../src/publish/files');
const oidc = require('../src/publish/oidc');
const { publishAll, planPublish, readPublishInputs } = require('../src/publish');
const { cleanEnv, redact, addSecret } = require('../src/publish/run');
const { compare } = require('../src/util/versions');

const posix = process.platform !== 'win32';
const FAKE = path.join(__dirname, 'helpers', 'fake-cli.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upb-pub-'));

const CLEAR = [
  'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'PYPI_TOKEN', 'PYPI_API_TOKEN', 'TWINE_PASSWORD', 'TWINE_USERNAME', 'NUGET_API_KEY',
  'GEM_HOST_API_KEY', 'RUBYGEMS_API_KEY', 'REGISTRY_USERNAME', 'REGISTRY_PASSWORD', 'ACTIONS_ID_TOKEN_REQUEST_URL',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'GITHUB_API_URL', 'GITHUB_REPOSITORY', 'GITHUB_REPOSITORY_OWNER', 'GITHUB_ACTOR',
  'GITHUB_ACTIONS', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'RUNNER_TEMP', 'FAKE_LOG', 'FAKE_NPM_VERSION',
  'FAKE_NPM_PUBLISHED', 'FAKE_NPM_FAIL', 'FAKE_TWINE_SKIP', 'FAKE_TWINE_DUP', 'FAKE_TWINE_CHECK_FAIL', 'FAKE_NUGET_CONFLICT',
  'FAKE_GEM_REPUSH', 'FAKE_PUSH_FAIL', 'FAKE_LOADED', 'FAKE_HELM_EXISTS',
];

/** Run `fn` with exactly these variables set (and the CLEAR list unset), then restore. */
async function withEnv(vars, fn) {
  const keys = new Set([...CLEAR, ...Object.keys(vars)]);
  const saved = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = String(v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.exitCode = 0;
  }
}

/** A PATH with the stand-in tools and node, and nothing else. */
function fakePath(tools) {
  const bin = tmp();
  for (const t of tools) {
    fs.copyFileSync(FAKE, path.join(bin, t));
    fs.chmodSync(path.join(bin, t), 0o755);
  }
  const nodeDir = tmp();
  fs.symlinkSync(process.execPath, path.join(nodeDir, 'node'));
  return [bin, nodeDir].join(path.delimiter);
}

const calls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function inputs(outputDir, over = {}) {
  return {
    outputDir,
    targets: [],
    dryRun: false,
    skipExisting: true,
    failFast: true,
    githubToken: '',
    npmRegistry: 'https://registry.npmjs.org/',
    npmTag: '',
    npmStage: false,
    pypiUrl: 'https://upload.pypi.org/legacy/',
    nugetSource: 'https://api.nuget.org/v3/index.json',
    nugetUser: '',
    rubygemsHost: 'https://rubygems.org',
    imagePrefix: '',
    imageTags: [],
    chartPrefix: '',
    releaseTag: '',
    ...over,
  };
}
const ghEnv = (dir, over = {}) => ({ workspace: dir, event: 'push', refType: 'tag', refName: 'v1.2.0', repository: 'o/r', ...over });
const byFile = (results) => Object.fromEntries(results.map((r) => [r.file, r]));

/** A workspace with one package folder (`_packages`) holding `pkgs`. */
function workspace(pkgs, opts) {
  const ws = tmp();
  const out = path.join(ws, '_packages');
  P.writePackages(out, pkgs, opts);
  return { ws, out };
}

const ALL = () => ({
  'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }),
  'python/demo_py-0.4.0-py3-none-any.whl': P.wheel('demo_py', '0.4.0'),
  'python/demo_py-0.4.0.tar.gz': P.sdist('demo_py', '0.4.0'),
  'dotnet/Demo.Lib.2.0.0.nupkg': P.nupkg('Demo.Lib', '2.0.0'),
  'ruby/demo-gem-0.1.0.gem': P.gem('demo-gem', '0.1.0'),
  'docker/demo-1.2.0.tar': P.image(['demo:1.2.0']),
  'helm/mychart-0.3.0.tgz': P.chart('mychart', '0.3.0'),
  'go/app_1.2.0_linux_amd64.tar.gz': P.tgz({ 'app_1.2.0_linux_amd64/app': 'ELF' }),
  'debian/hello_1.0_amd64.deb': Buffer.from('!<arch>\n'),
});

// ------------------------------------------------------------------ files

test('publish files: every package kind is recognised by its content', async () => {
  const { out } = workspace({
    ...ALL(),
    // an npm package that ships a Chart.yaml at its root is still an npm package
    'node/chart-tools-1.0.0.tgz': P.tgz({ 'package/package.json': JSON.stringify({ name: 'chart-tools', version: '1.0.0' }), 'package/Chart.yaml': 'name: x\nversion: 1\n' }),
    'gems/native-1.0.0-x86_64-linux.gem': P.gem('native', '1.0.0', 'x86_64-linux'),
  });
  const c = files.collect(out);
  assert.deepEqual(c.mismatched, []);
  const info = {};
  for (const f of c.files) info[f.rel] = await files.inspect(f);
  const brief = (i) => [i.kind, i.name || null, i.version || null];
  assert.deepEqual(brief(info['node/demo-npm-1.2.0.tgz']), ['npm', 'demo-npm', '1.2.0']);
  assert.deepEqual(brief(info['node/chart-tools-1.0.0.tgz']), ['npm', 'chart-tools', '1.0.0']);
  assert.deepEqual(brief(info['python/demo_py-0.4.0-py3-none-any.whl']), ['wheel', 'demo_py', '0.4.0']);
  assert.deepEqual(brief(info['python/demo_py-0.4.0.tar.gz']), ['sdist', 'demo_py', '0.4.0']);
  assert.deepEqual(brief(info['dotnet/Demo.Lib.2.0.0.nupkg']), ['nupkg', 'Demo.Lib', '2.0.0']);
  assert.deepEqual(brief(info['ruby/demo-gem-0.1.0.gem']), ['gem', 'demo-gem', '0.1.0']);
  assert.equal(info['gems/native-1.0.0-x86_64-linux.gem'].platform, 'x86_64-linux');
  assert.deepEqual(info['docker/demo-1.2.0.tar'], { kind: 'image', tags: ['demo:1.2.0'] });
  assert.deepEqual(brief(info['helm/mychart-0.3.0.tgz']), ['chart', 'mychart', '0.3.0']);
  assert.equal(info['go/app_1.2.0_linux_amd64.tar.gz'].kind, 'other');
  assert.equal(info['debian/hello_1.0_amd64.deb'].kind, 'other');
  // the marker and SHA256SUMS are not packages
  assert.ok(!c.files.some((f) => /SHA256SUMS|package-builder-output/.test(f.rel)));
});

test('publish files: a file that no longer matches SHA256SUMS stops everything', async () => {
  const { ws, out } = workspace({ 'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }) });
  fs.appendFileSync(path.join(out, 'node/demo-npm-1.2.0.tgz'), 'tampered');
  await withEnv({}, async () => {
    await assert.rejects(publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['npm'], dryRun: true }) }), /checksum check failed, so nothing was published:\n {2}node\/demo-npm-1\.2\.0\.tgz: sha256 is/);
  });

  // a listed file that is missing is only a warning; a path outside the folder is an error
  const ok = workspace({ 'a.txt': Buffer.from('a') });
  fs.appendFileSync(path.join(ok.out, 'SHA256SUMS'), `${'0'.repeat(64)}  gone.txt\n`);
  let c = files.collect(ok.out);
  assert.deepEqual([c.mismatched, c.missing], [[], ['gone.txt']]);
  fs.appendFileSync(path.join(ok.out, 'SHA256SUMS'), `${'0'.repeat(64)}  ../outside.txt\n`);
  fs.writeFileSync(path.join(ok.ws, 'outside.txt'), 'x');
  c = files.collect(ok.out);
  assert.match(c.mismatched[0], /outside its folder/);
});

test('publish: publish-to is checked and pull request events are refused', async () => {
  const { ws, out } = workspace({ 'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }) });
  await withEnv({}, async () => {
    await assert.rejects(publishAll({ env: ghEnv(ws), inputs: inputs(out) }), /publish-to is empty/);
    await assert.rejects(publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['npm', 'maven'] }) }), /unknown publish-to target\(s\): maven/);
    await assert.rejects(publishAll({ env: ghEnv(ws, { event: 'pull_request_target' }), inputs: inputs(out, { targets: ['npm'] }) }), /refusing to publish from a pull_request_target event/);
    await assert.rejects(publishAll({ env: ghEnv(ws), inputs: inputs(path.join(ws, 'nope'), { targets: ['npm'] }) }), /output-dir 'nope' does not exist/);
    await assert.rejects(publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'] }) }), /nothing to publish: _packages has no file for pypi/);
  });
});

test('publish inputs: a folder feed is made absolute, URLs stay; NuGet versions are normalized', async () => {
  const ws = tmp();
  const feed = (v) => withEnv({ INPUT_NUGET_SOURCE: v }, async () => readPublishInputs({ workspace: ws }).nugetSource);
  assert.equal(await feed('feeds/nuget'), path.join(ws, 'feeds', 'nuget'));
  assert.equal(await feed(''), 'https://api.nuget.org/v3/index.json');
  for (const url of ['https://nuget.pkg.github.com/o/index.json', 'file:///srv/feed']) assert.equal(await feed(url), url);
  const T = require('../src/publish/targets');
  const cases = { '1.0': '1.0.0', '1.0.0.0': '1.0.0', '1.2.3.4': '1.2.3.4', '01.2.3-Beta.1+abc': '1.2.3-Beta.1', '2.0.0-rc-1': '2.0.0-rc-1' };
  for (const [v, want] of Object.entries(cases)) assert.equal(T.nugetVersion(v), want, v);
  assert.equal(T.inFolderFeed(path.join(ws, 'missing'), 'A', '1.0.0'), null);
});

// ------------------------------------------------------------------ OIDC

test('oidc: PyPI, RubyGems and NuGet trusted publishing exchanges', async () => {
  const srv = await mock.start();
  try {
    await withEnv({}, async () => {
      await assert.rejects(oidc.githubIdToken('pypi'), /permissions: id-token: write/);
    });
    await withEnv({ ACTIONS_ID_TOKEN_REQUEST_URL: `${srv.base}/oidc?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token' }, async () => {
      assert.equal(await oidc.pypiToken(`${srv.base}/legacy/`), 'pypi-minted-token');
      const idReq = srv.state.requests.find((r) => r.path === '/oidc');
      assert.deepEqual(idReq.query, { 'api-version': '2.0', audience: 'pypi-test' });
      assert.equal(idReq.auth, 'Bearer request-token');
      srv.state.rejectPypi = true;
      await assert.rejects(oidc.pypiToken(`${srv.base}/legacy/`), /refused the trusted publishing exchange \(HTTP 422\): invalid-publisher: valid token, but no corresponding publisher/);

      assert.equal(await oidc.rubygemsToken(srv.base), 'rubygems-minted-key');
      assert.ok(srv.state.requests.some((r) => r.path === '/oidc' && r.query.audience === '127.0.0.1'));

      assert.equal(await oidc.nugetToken({ user: 'alice', tokenUrl: `${srv.base}/api/v2/token` }), 'nuget-minted-key');
      await assert.rejects(oidc.nugetToken({ user: 'bob', tokenUrl: `${srv.base}/api/v2/token` }), /No matching trust policy.*nuget-user must be the user/);
    });
  } finally {
    await srv.close();
  }
});

test('run: a registry client only ever sees its own credential', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { NPM_TOKEN: 'n', GITHUB_TOKEN: 'g', INPUT_GITHUB_TOKEN: 'i', TWINE_PASSWORD: 't', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'a', HOME_SOMETHING: 'kept' });
    const e = cleanEnv({ GEM_HOST_API_KEY: 'mine' });
    for (const k of ['NPM_TOKEN', 'GITHUB_TOKEN', 'INPUT_GITHUB_TOKEN', 'TWINE_PASSWORD', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN']) assert.equal(e[k], undefined, k);
    assert.equal(e.GEM_HOST_API_KEY, 'mine');
    assert.equal(e.HOME_SOMETHING, 'kept');
    assert.equal(cleanEnv({}, ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']).ACTIONS_ID_TOKEN_REQUEST_TOKEN, 'a');
    addSecret('s3cr3t-value');
    assert.equal(redact('token=s3cr3t-value!'), 'token=***!');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

// ------------------------------------------------------------------ GitHub Releases

test('github-release: a new release is drafted, filled, checksummed and published; a re-run changes nothing', async () => {
  const srv = await mock.start();
  const pkgs = {
    'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }),
    'python/demo_py-0.4.0-py3-none-any.whl': P.wheel('demo_py', '0.4.0'),
    'docker/demo-1.2.0.tar': P.image(['demo:1.2.0']),
    'go/app_1.2.0_linux_amd64.tar.gz': P.tgz({ 'app/app': 'ELF' }),
  };
  const { ws, out } = workspace(pkgs);
  const opts = inputs(out, { targets: ['github-release'], githubToken: 'gh-token' });
  try {
    await withEnv({ GITHUB_API_URL: srv.base }, async () => {
      const first = await publishAll({ env: ghEnv(ws), inputs: opts });
      const r = byFile(first.results);
      assert.equal(process.exitCode, 0);
      assert.deepEqual(Object.keys(r).sort(), ['SHA256SUMS', 'go/app_1.2.0_linux_amd64.tar.gz', 'node/demo-npm-1.2.0.tgz', 'python/demo_py-0.4.0-py3-none-any.whl']);
      assert.ok(Object.values(r).every((x) => x.status === 'published'), JSON.stringify(first.results));
      const rel = srv.state.releases[0];
      assert.deepEqual([rel.tag_name, rel.created.draft, rel.created.prerelease, rel.created.generate_release_notes], ['v1.2.0', true, false, true]);
      assert.deepEqual(rel.patched, { draft: false, make_latest: 'legacy' });
      assert.equal(first.releaseUrl, 'https://github.example/o/r/releases/tag/v1.2.0');
      const sums = srv.state.assets.find((a) => a.name === 'SHA256SUMS').body;
      assert.equal(sums, ['go/app_1.2.0_linux_amd64.tar.gz', 'node/demo-npm-1.2.0.tgz', 'python/demo_py-0.4.0-py3-none-any.whl']
        .map((f) => `${P.sha256(pkgs[f])}  ${path.basename(f)}`).sort((a, b) => a.split('  ')[1].localeCompare(b.split('  ')[1])).join('\n') + '\n');

      const uploads = srv.state.assets.length;
      const second = await publishAll({ env: ghEnv(ws), inputs: opts });
      assert.ok(second.results.every((x) => x.status === 'exists'), JSON.stringify(second.results));
      assert.equal(srv.state.assets.length, uploads);
      assert.equal(srv.state.requests.filter((q) => q.method === 'PATCH').length, 1);

      // the same name with other bytes is never skipped silently
      const changed = workspace({ ...pkgs, 'go/app_1.2.0_linux_amd64.tar.gz': P.tgz({ 'app/app': 'ELF2' }) });
      const third = await publishAll({ env: ghEnv(changed.ws), inputs: inputs(changed.out, { targets: ['github-release'], githubToken: 'gh-token' }) });
      assert.match(byFile(third.results)['go/app_1.2.0_linux_amd64.tar.gz'].detail, /already has a different app_1\.2\.0_linux_amd64\.tar\.gz/);
      assert.equal(process.exitCode, 1);
      process.exitCode = 0;

      // a prerelease tag makes a prerelease and never asks to be "latest"
      const pre = await publishAll({ env: ghEnv(ws, { refName: 'v2.0.0-rc.1' }), inputs: opts });
      assert.ok(pre.results.every((x) => x.status === 'published'));
      const preRel = srv.state.releases.find((x) => x.tag_name === 'v2.0.0-rc.1');
      assert.equal(preRel.created.prerelease, true);
      assert.deepEqual(preRel.patched, { draft: false });

      // no tag on GitHub: nothing is created
      const missing = await publishAll({ env: ghEnv(ws), inputs: { ...opts, releaseTag: 'v9.9.9' } });
      assert.ok(missing.results.every((x) => x.status === 'failed' && /tag v9\.9\.9 does not exist/.test(x.detail)));
      assert.equal(srv.state.releases.length, 2);
    });
  } finally {
    await srv.close();
  }
});

test('github-release: two different files of one name fail; for an SBOM the error says what to change', async () => {
  // one project built on two runners, each with sbom on: the same names, other bytes
  const { ws, out } = workspace({
    'packages-linux-x64/node/web-1.0.0.spdx.json': '{"spdxVersion":"SPDX-2.3","creationInfo":{"created":"2026-12-16T10:00:00Z"}}',
    'packages-macos-arm64/node/web-1.0.0.spdx.json': '{"spdxVersion":"SPDX-2.3","creationInfo":{"created":"2026-12-16T10:00:07Z"}}',
    'packages-linux-x64/go/cli': 'ELF',
    'packages-macos-arm64/go/cli': 'Mach-O',
  });
  await withEnv({}, async () => {
    const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['github-release'], dryRun: true, failFast: false }) });
    const r = byFile(results);
    assert.equal(r['packages-linux-x64/node/web-1.0.0.spdx.json'].status, 'dry-run');
    assert.equal(r['packages-macos-arm64/node/web-1.0.0.spdx.json'].status, 'failed');
    assert.match(r['packages-macos-arm64/node/web-1.0.0.spdx.json'].detail, /two different files are named web-1\.0\.0\.spdx\.json .*turn sbom on in one of the jobs/);
    assert.match(r['packages-macos-arm64/go/cli'].detail, /two different files are named cli .*must be unique$/);
    assert.equal(process.exitCode, 1);
  });
});

// ------------------------------------------------------------------ registry clients (stand-ins; POSIX)

test('npm: token, dist-tags, existing versions, older lines and trusted publishing', { skip: !posix && 'stand-in tools are POSIX scripts' }, async () => {
  const { ws, out } = workspace({
    'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }),
    'node/acme-beta-1.3.0-rc.1.tgz': P.npmTgz({ name: '@acme/beta', version: '1.3.0-rc.1' }),
    'node/internal-0.0.1.tgz': P.npmTgz({ name: 'internal', version: '0.0.1', private: true }),
  });
  const base = { PATH: fakePath(['npm']), RUNNER_TEMP: tmp() };
  const opts = inputs(out, { targets: ['npm'] });

  let log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log, NPM_TOKEN: 'npm-secret', FAKE_NPM_PUBLISHED: '{"demo-npm":["1.0.0","1.1.0"]}' }, async () => {
    const { results } = await publishAll({ env: ghEnv(ws), inputs: opts });
    const r = byFile(results);
    assert.equal(r['node/demo-npm-1.2.0.tgz'].status, 'published');
    assert.equal(r['node/demo-npm-1.2.0.tgz'].url, 'https://www.npmjs.com/package/demo-npm/v/1.2.0');
    assert.deepEqual([r['node/acme-beta-1.3.0-rc.1.tgz'].status, r['node/acme-beta-1.3.0-rc.1.tgz'].detail], ['published', 'dist-tag next']);
    assert.equal(r['node/internal-0.0.1.tgz'].status, 'skipped');
    const pubs = calls(log).filter((c) => c.args[0] === 'publish');
    assert.equal(pubs.length, 2);
    assert.ok(pubs.some((c) => c.args.join(' ').endsWith('acme-beta-1.3.0-rc.1.tgz --tag next')));
    assert.ok(pubs.some((c) => c.args.length === 2 && c.args[1].endsWith('demo-npm-1.2.0.tgz')));
    for (const c of calls(log)) {
      assert.deepEqual(c.secretEnv, ['UPB_NPM_TOKEN'], 'npm sees its token only through UPB_NPM_TOKEN');
      assert.equal(c.values.UPB_NPM_TOKEN, 'npm-secret');
      assert.match(c.npmrc, /^registry=https:\/\/registry\.npmjs\.org\/\n\/\/registry\.npmjs\.org\/:_authToken=\$\{UPB_NPM_TOKEN\}\n$/);
    }
  });

  // publishConfig.registry: npm would follow it, with a credential meant for another registry
  const routed = workspace({
    'node/elsewhere-1.0.0.tgz': P.npmTgz({ name: 'elsewhere', version: '1.0.0', publishConfig: { registry: 'https://npm.pkg.github.com' } }),
    'node/here-1.0.0.tgz': P.npmTgz({ name: 'here', version: '1.0.0', publishConfig: { registry: 'https://registry.npmjs.org', access: 'public' } }),
  });
  await withEnv({ ...base, FAKE_LOG: path.join(tmp(), 'log'), NPM_TOKEN: 'x' }, async () => {
    const r = byFile((await publishAll({ env: ghEnv(routed.ws), inputs: inputs(routed.out, { targets: ['npm'], failFast: false }) })).results);
    assert.equal(r['node/here-1.0.0.tgz'].status, 'published');
    assert.deepEqual([r['node/elsewhere-1.0.0.tgz'].status, r['node/elsewhere-1.0.0.tgz'].detail], [
      'failed',
      'package.json sends elsewhere to https://npm.pkg.github.com (publishConfig.registry), but npm-registry is https://registry.npmjs.org/: publish it in a step with npm-registry: https://npm.pkg.github.com',
    ]);
  });

  // already published: skipped, or an error with skip-existing off
  const one = workspace({ 'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }) });
  log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log, NPM_TOKEN: 'x', FAKE_NPM_PUBLISHED: '{"demo-npm":["1.2.0"]}' }, async () => {
    let res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'] }) });
    assert.equal(res.results[0].status, 'exists');
    assert.ok(!calls(log).some((c) => c.args[0] === 'publish'));
    res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'], skipExisting: false }) });
    assert.match(res.results[0].detail, /demo-npm@1\.2\.0 is already published/);
  });

  // an older line needs an explicit dist-tag
  await withEnv({ ...base, FAKE_LOG: path.join(tmp(), 'log'), NPM_TOKEN: 'x', FAKE_NPM_PUBLISHED: '{"demo-npm":["2.0.0"]}' }, async () => {
    let res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'] }) });
    assert.match(res.results[0].detail, /2\.0\.0 is newer than 1\.2\.0: set npm-tag \(for example npm-tag: v1\)/);
    res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'], npmTag: 'v1' }) });
    assert.deepEqual([res.results[0].status, res.results[0].detail], ['published', 'dist-tag v1']);
  });

  // no token, but the job can mint an OIDC token: npm 11.5.1+ is needed (installed when older)
  log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log, FAKE_NPM_VERSION: '10.9.2', ACTIONS_ID_TOKEN_REQUEST_URL: 'http://127.0.0.1:9/oidc?x=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token' }, async () => {
    const res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'] }) });
    if (compare(process.versions.node, '22.14.0') < 0) {
      assert.match(res.results[0].detail, /needs Node 22\.14 or later/);
      return;
    }
    assert.equal(res.results[0].status, 'published', JSON.stringify(res.results));
    const c = calls(log);
    assert.ok(c.some((x) => x.args[0] === 'install' && x.args.includes('npm@11.21.3')));
    const pub = c.find((x) => x.args[0] === 'publish');
    assert.equal(pub.viaInstalled, true);
    assert.deepEqual(pub.secretEnv.sort(), ['ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL']);
    assert.doesNotMatch(pub.npmrc, /_authToken/);
  });

  // npm-stage runs `npm stage publish`; no credential at all is an error
  log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log, NPM_TOKEN: 'x' }, async () => {
    const res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'], npmStage: true }) });
    assert.equal(res.results[0].status, 'staged');
    assert.deepEqual(calls(log).find((x) => x.args[0] === 'stage').args.slice(0, 2), ['stage', 'publish']);
  });
  await withEnv({ ...base, FAKE_LOG: path.join(tmp(), 'log') }, async () => {
    const res = await publishAll({ env: ghEnv(one.ws), inputs: inputs(one.out, { targets: ['npm'] }) });
    assert.match(res.results[0].detail, /no credential for npm: set NODE_AUTH_TOKEN or NPM_TOKEN, or give the job `permissions: id-token: write`/);
  });
});

test('pypi: twine in a venv, with a token or a trusted publishing token', { skip: !posix && 'stand-in tools are POSIX scripts' }, async () => {
  const srv = await mock.start();
  const { ws, out } = workspace({ 'python/demo_py-0.4.0-py3-none-any.whl': P.wheel('demo_py', '0.4.0'), 'python/demo_py-0.4.0.tar.gz': P.sdist('demo_py', '0.4.0') });
  const base = { PATH: fakePath(['python3']), RUNNER_TEMP: tmp() };
  try {
    let log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, PYPI_TOKEN: 'pypi-secret', NPM_TOKEN: 'not-for-twine' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'] }) });
      assert.deepEqual(results.map((x) => x.status), ['published', 'published']);
      assert.equal(byFile(results)['python/demo_py-0.4.0-py3-none-any.whl'].url, 'https://pypi.org/project/demo_py/0.4.0/');
      const c = calls(log);
      assert.ok(c.some((x) => x.args.join(' ').startsWith('-m venv ')));
      assert.ok(c.some((x) => x.args.includes('twine==7.0.0')));
      const uploads = c.filter((x) => x.args[2] === 'upload');
      assert.equal(uploads.length, 2);
      for (const u of uploads) {
        assert.deepEqual(u.secretEnv, ['TWINE_PASSWORD']);
        assert.deepEqual([u.values.TWINE_USERNAME, u.values.TWINE_PASSWORD], ['__token__', 'pypi-secret']);
        assert.ok(u.args.includes('--skip-existing') && u.args.includes('https://upload.pypi.org/legacy/'));
      }
    });

    // a file PyPI already has is skipped by twine itself
    log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, PYPI_TOKEN: 'x', FAKE_TWINE_SKIP: '1' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'] }) });
      assert.deepEqual(results.map((x) => x.status), ['exists', 'exists']);
    });

    // trusted publishing: the venv is reused and twine gets the minted token
    log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, ACTIONS_ID_TOKEN_REQUEST_URL: `${srv.base}/oidc?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'], pypiUrl: `${srv.base}/legacy/` }) });
      assert.deepEqual(results.map((x) => [x.status, x.url]), [['published', ''], ['published', '']]);
      const c = calls(log);
      assert.ok(!c.some((x) => x.args[1] === 'venv' || x.args[1] === 'pip'), 'venv reused');
      const up = c.find((x) => x.args[2] === 'upload');
      assert.equal(up.values.TWINE_PASSWORD, 'pypi-minted-token');
      assert.deepEqual(up.secretEnv, ['TWINE_PASSWORD']);
    });

    // another index: no --skip-existing (twine 7 refuses it there); a duplicate is read from the answer
    log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, PYPI_TOKEN: 'x', FAKE_TWINE_DUP: '1' }, async () => {
      let res = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'], pypiUrl: 'https://pypi.example.test/' }) });
      assert.deepEqual(res.results.map((x) => x.status), ['exists', 'exists']);
      const up = calls(log).find((x) => x.args[2] === 'upload');
      assert.ok(up.args.includes('--verbose') && !up.args.includes('--skip-existing'), up.args.join(' '));
      res = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'], pypiUrl: 'https://pypi.example.test/', skipExisting: false, failFast: false }) });
      assert.deepEqual(res.results.map((x) => [x.status, x.detail]), [
        ['failed', 'demo_py-0.4.0-py3-none-any.whl is already on the index'],
        ['failed', 'demo_py-0.4.0.tar.gz is already on the index'],
      ]);
    });

    // a failing `twine check` uploads nothing
    log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, PYPI_TOKEN: 'x', FAKE_TWINE_CHECK_FAIL: '1' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi'], failFast: false }) });
      assert.ok(results.every((x) => x.status === 'failed' && /^twine check:/.test(x.detail)));
      assert.ok(!calls(log).some((x) => x.args[2] === 'upload'));
    });
  } finally {
    await srv.close();
  }
});

test('nuget and rubygems: API keys, GitHub Packages, trusted publishing and duplicates', { skip: !posix && 'stand-in tools are POSIX scripts' }, async () => {
  const srv = await mock.start();
  const { ws, out } = workspace({ 'dotnet/Demo.Lib.2.0.0.nupkg': P.nupkg('Demo.Lib', '2.0.0'), 'ruby/demo-gem-0.1.0.gem': P.gem('demo-gem', '0.1.0') });
  const base = { PATH: fakePath(['dotnet', 'gem']), RUNNER_TEMP: tmp() };
  try {
    let log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, NUGET_API_KEY: 'nuget-secret', GEM_HOST_API_KEY: 'gem-secret' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['nuget', 'rubygems'], rubygemsHost: srv.base }) });
      const r = byFile(results);
      assert.deepEqual([r['dotnet/Demo.Lib.2.0.0.nupkg'].status, r['dotnet/Demo.Lib.2.0.0.nupkg'].url], ['published', 'https://www.nuget.org/packages/Demo.Lib/2.0.0']);
      assert.equal(r['ruby/demo-gem-0.1.0.gem'].status, 'published');
      const c = calls(log);
      const push = c.find((x) => x.tool === 'dotnet');
      assert.deepEqual(push.args.slice(0, 2), ['nuget', 'push']);
      assert.deepEqual(push.args.slice(3), ['--source', 'https://api.nuget.org/v3/index.json', '--api-key', 'nuget-secret', '--skip-duplicate']);
      assert.deepEqual(push.secretEnv, []);
      const gem = c.find((x) => x.tool === 'gem');
      assert.deepEqual(gem.args.slice(2), ['--host', srv.base]);
      assert.deepEqual([gem.secretEnv, gem.values.GEM_HOST_API_KEY], [['GEM_HOST_API_KEY'], 'gem-secret']);
    });

    // duplicates are reported as "exists"; a version the gem server lists is not pushed at all
    log = path.join(tmp(), 'log');
    srv.state.gemVersions.push({ number: '0.1.0', platform: 'ruby' });
    await withEnv({ ...base, FAKE_LOG: log, NUGET_API_KEY: 'k', GEM_HOST_API_KEY: 'k', FAKE_NUGET_CONFLICT: '1' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['nuget', 'rubygems'], rubygemsHost: srv.base }) });
      assert.deepEqual(results.map((x) => x.status), ['exists', 'exists']);
      assert.ok(!calls(log).some((x) => x.tool === 'gem'));
    });
    srv.state.gemVersions.pop();

    // GitHub Packages takes the github-token; RubyGems trusted publishing mints a key
    log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, ACTIONS_ID_TOKEN_REQUEST_URL: `${srv.base}/oidc?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token', FAKE_GEM_REPUSH: '1' }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['nuget', 'rubygems'], githubToken: 'gh-token', nugetSource: 'https://nuget.pkg.github.com/o/index.json', rubygemsHost: srv.base }) });
      assert.deepEqual(results.map((x) => x.status), ['published', 'exists']);
      const c = calls(log);
      assert.ok(c.find((x) => x.tool === 'dotnet').args.join(' ').includes('--api-key gh-token'));
      assert.equal(c.find((x) => x.tool === 'gem').values.GEM_HOST_API_KEY, 'rubygems-minted-key');
    });

    // a folder feed needs no key, and is looked in first: a flat folder ignores --skip-duplicate
    const feed = path.join(ws, 'feed');
    for (const [skipExisting, want] of [[true, 'published'], [true, 'exists'], [false, 'failed']]) {
      log = path.join(tmp(), 'log');
      await withEnv({ ...base, FAKE_LOG: log }, async () => {
        const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['nuget'], nugetSource: feed, skipExisting }) });
        assert.equal(results[0].status, want);
        const pushes = calls(log).filter((x) => x.tool === 'dotnet');
        if (want === 'published') assert.deepEqual(pushes.map((x) => x.args.slice(3)), [['--source', feed, '--skip-duplicate']]);
        else assert.deepEqual(pushes, []);
        if (want === 'failed') assert.equal(results[0].detail, `Demo.Lib 2.0.0 is already in ${feed}`);
      });
    }
    assert.ok(fs.existsSync(path.join(feed, 'Demo.Lib.2.0.0.nupkg')));
    // the hierarchical layout (lower case, normalized version) is found too, dry run included
    const tree = path.join(ws, 'tree');
    fs.mkdirSync(path.join(tree, 'demo.lib', '2.0.0'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'demo.lib', '2.0.0', 'demo.lib.2.0.0.nupkg'), 'x');
    await withEnv({ ...base, FAKE_LOG: path.join(tmp(), 'log') }, async () => {
      for (const dryRun of [false, true]) {
        const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['nuget'], nugetSource: `file://${tree}`, dryRun }) });
        assert.equal(results[0].status, 'exists');
      }
    });

    // nuget.org without a key or a nuget-user is an error that says what to set
    await withEnv({ ...base, FAKE_LOG: path.join(tmp(), 'log') }, async () => {
      const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['nuget'] }) });
      assert.match(results[0].detail, /no credential for NuGet: set NUGET_API_KEY, or set nuget-user/);
    });
  } finally {
    await srv.close();
  }
});

test('images and helm: logins in a private config, tags, and duplicate tags', { skip: !posix && 'stand-in tools are POSIX scripts' }, async () => {
  const { ws, out } = workspace({ 'docker/demo-1.2.0.tar': P.image(['demo:1.2.0']), 'helm/mychart-0.3.0.tgz': P.chart('mychart', '0.3.0') });
  const base = { PATH: fakePath(['docker', 'helm']), RUNNER_TEMP: tmp(), GITHUB_REPOSITORY_OWNER: 'Acme', GITHUB_ACTOR: 'octo-bot' };
  let log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log }, async () => {
    const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['images', 'helm'], githubToken: 'gh-token', imageTags: ['latest'] }) });
    const r = byFile(results);
    assert.deepEqual([r['docker/demo-1.2.0.tar'].status, r['docker/demo-1.2.0.tar'].destination], ['published', 'ghcr.io/acme/demo:1.2.0, ghcr.io/acme/demo:latest']);
    assert.deepEqual([r['helm/mychart-0.3.0.tgz'].status, r['helm/mychart-0.3.0.tgz'].destination], ['published', 'oci://ghcr.io/acme/charts/mychart:0.3.0']);
    const c = calls(log);
    const dockerLogin = c.find((x) => x.tool === 'docker' && x.args[0] === 'login');
    assert.deepEqual(dockerLogin.args, ['login', 'ghcr.io', '--username', 'octo-bot', '--password-stdin']);
    assert.equal(dockerLogin.stdin, 'gh-token');
    assert.ok(dockerLogin.values.DOCKER_CONFIG && !fs.existsSync(dockerLogin.values.DOCKER_CONFIG), 'private docker config, removed afterwards');
    assert.deepEqual(c.filter((x) => x.tool === 'docker' && x.args[0] !== 'login').map((x) => x.args.join(' ')).map((s) => s.replace(/\S*demo-1\.2\.0\.tar/, 'demo.tar')), [
      'load -i demo.tar', 'tag demo:1.2.0 ghcr.io/acme/demo:1.2.0', 'push ghcr.io/acme/demo:1.2.0', 'tag demo:1.2.0 ghcr.io/acme/demo:latest', 'push ghcr.io/acme/demo:latest',
    ]);
    const helmLogin = c.find((x) => x.tool === 'helm' && x.args[0] === 'registry');
    assert.deepEqual([helmLogin.args.slice(0, 3), helmLogin.stdin], [['registry', 'login', 'ghcr.io'], 'gh-token']);
    assert.ok(helmLogin.values.HELM_REGISTRY_CONFIG);
    const helmShow = c.find((x) => x.tool === 'helm' && x.args[0] === 'show');
    assert.deepEqual(helmShow.args, ['show', 'chart', 'oci://ghcr.io/acme/charts/mychart', '--version', '0.3.0']);
    assert.equal(helmShow.values.HELM_REGISTRY_CONFIG, helmLogin.values.HELM_REGISTRY_CONFIG, 'looked up with the same login');
    assert.deepEqual(c.find((x) => x.tool === 'helm' && x.args[0] === 'push').args.slice(2), ['oci://ghcr.io/acme/charts']);
    assert.ok(c.every((x) => x.secretEnv.length === 0), 'no credential in the environment of docker or helm');
  });

  // a chart version the registry has is not pushed again (a registry would move the tag)
  log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log, FAKE_HELM_EXISTS: '1' }, async () => {
    let res = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['helm'], githubToken: 'gh-token' }) });
    assert.deepEqual(res.results.map((x) => x.status), ['exists']);
    res = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['helm'], githubToken: 'gh-token', skipExisting: false }) });
    assert.deepEqual(res.results.map((x) => [x.status, x.detail]), [['failed', 'mychart 0.3.0 is already in oci://ghcr.io/acme/charts']]);
    assert.ok(!calls(log).some((x) => x.args[0] === 'push'));
  });

  // two tarballs with the same tag (two runners) cannot both be pushed
  const twin = workspace({ 'a/demo-1.2.0.tar': P.image(['demo:1.2.0']), 'b/demo-1.2.0.tar': P.image(['demo:1.2.0']) });
  await withEnv({ ...base, FAKE_LOG: path.join(tmp(), 'log') }, async () => {
    const { results } = await publishAll({ env: ghEnv(twin.ws), inputs: inputs(twin.out, { targets: ['images'], githubToken: 'gh-token', failFast: false }) });
    assert.deepEqual(results.map((x) => x.status), ['published', 'failed']);
    assert.match(results[1].detail, /ghcr\.io\/acme\/demo:1\.2\.0 would also be pushed from a\/demo-1\.2\.0\.tar/);
  });

  // other registries: REGISTRY_USERNAME/PASSWORD, or the runner's own login; local registries use plain HTTP
  log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log, REGISTRY_USERNAME: 'robot', REGISTRY_PASSWORD: 'reg-secret' }, async () => {
    await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['images'], imagePrefix: 'registry.example.com/team' }) });
    const loginCall = calls(log).find((x) => x.args[0] === 'login');
    assert.deepEqual([loginCall.args.slice(1, 4), loginCall.stdin], [['registry.example.com', '--username', 'robot'], 'reg-secret']);
  });
  log = path.join(tmp(), 'log');
  await withEnv({ ...base, FAKE_LOG: log }, async () => {
    const { results } = await publishAll({ env: ghEnv(ws), inputs: inputs(out, { targets: ['images', 'helm'], imagePrefix: 'docker.io/acme', chartPrefix: 'localhost:5000/charts' }) });
    assert.ok(results.every((x) => x.status === 'published'));
    const c = calls(log);
    assert.ok(!c.some((x) => x.args.includes('login')), 'no login: the runner is already logged in');
    assert.ok(!c.some((x) => x.values.DOCKER_CONFIG || x.values.HELM_REGISTRY_CONFIG));
    assert.deepEqual(c.filter((x) => x.tool === 'helm').map((x) => x.args.slice(2).join(' ')), ['oci://localhost:5000/charts/mychart --version 0.3.0 --plain-http', 'oci://localhost:5000/charts --plain-http']);
  });
});

test('publish: a dry run uploads nothing; fail-fast stops at the first failure', { skip: !posix && 'stand-in tools are POSIX scripts' }, async () => {
  const srv = await mock.start();
  const { ws, out } = workspace(ALL());
  const base = { PATH: fakePath(['npm', 'python3', 'dotnet', 'gem', 'docker', 'helm']), RUNNER_TEMP: tmp(), GITHUB_REPOSITORY_OWNER: 'acme', GITHUB_API_URL: srv.base };
  try {
    let log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log }, async () => {
      const targets = ['npm', 'pypi', 'nuget', 'rubygems', 'images', 'helm', 'github-release'];
      const { results } = await publishAll({ env: ghEnv(ws, { event: 'pull_request' }), inputs: inputs(out, { targets, dryRun: true, githubToken: 'gh-token', rubygemsHost: srv.base }) });
      assert.equal(process.exitCode, 0, JSON.stringify(results.filter((x) => x.status === 'failed')));
      assert.ok(results.every((x) => x.status === 'dry-run'), JSON.stringify(results.filter((x) => x.status !== 'dry-run')));
      assert.deepEqual([...new Set(results.map((x) => x.target))], targets);
      const c = calls(log);
      const allowed = (x) => (x.tool === 'npm' && (x.args[0] === 'view' || x.args.includes('--dry-run'))) || (x.tool.startsWith('python') && ['venv', 'pip', 'twine'].includes(x.args[1]) && x.args[2] !== 'upload') || (x.tool === 'helm' && x.args[0] === 'show');
      assert.deepEqual(c.filter((x) => !allowed(x)), [], 'only read-only commands run in a dry run');
      // in a temporary folder, so the checkout's .npmrc, global.json or NuGet.Config play no part
      const temp = fs.realpathSync(base.RUNNER_TEMP) + path.sep;
      assert.deepEqual(c.filter((x) => !x.cwd.startsWith(temp)).map((x) => `${x.tool} ${x.args[0]} ${x.args[1]}`), []);
      assert.ok(!srv.state.requests.some((q) => q.method !== 'GET'), 'the GitHub API is only read');
      assert.ok(!c.some((x) => x.tool === 'npm' && x.args[0] === 'publish' && !x.args.includes('--dry-run')));
    });

    const two = workspace({ 'node/demo-npm-1.2.0.tgz': P.npmTgz({ name: 'demo-npm', version: '1.2.0' }), 'python/demo_py-0.4.0-py3-none-any.whl': P.wheel('demo_py', '0.4.0') });
    log = path.join(tmp(), 'log');
    await withEnv({ ...base, FAKE_LOG: log, NPM_TOKEN: 'x', PYPI_TOKEN: 'y', FAKE_NPM_FAIL: 'npm error code E403\nnpm error 403 Forbidden - PUT https://registry.npmjs.org/demo-npm' }, async () => {
      let res = await publishAll({ env: ghEnv(two.ws), inputs: inputs(two.out, { targets: ['npm', 'pypi'] }) });
      assert.deepEqual(res.results.map((x) => [x.target, x.status]), [['npm', 'failed'], ['pypi', 'not-run']]);
      assert.match(res.results[0].detail, /403 Forbidden/);
      assert.equal(process.exitCode, 1);
      process.exitCode = 0;
      res = await publishAll({ env: ghEnv(two.ws), inputs: inputs(two.out, { targets: ['npm', 'pypi'], failFast: false }) });
      assert.deepEqual(res.results.map((x) => [x.target, x.status]), [['npm', 'failed'], ['pypi', 'published']]);
    });
  } finally {
    await srv.close();
  }
});

test('publish plan: the toolchains the publish step needs', async () => {
  const { ws, out } = workspace(ALL());
  const empty = tmp();
  await withEnv({ PATH: empty }, async () => {
    const plan = await planPublish({ env: ghEnv(ws), inputs: inputs(out, { targets: ['pypi', 'nuget', 'rubygems', 'helm', 'github-release'] }) });
    assert.deepEqual(plan, { 'python-version': '3.x', 'dotnet-version': '10.0.x', 'ruby-version': 'ruby', 'setup-helm': 'true' });
    // npm with a token: the runner's Node will do
    process.env.NPM_TOKEN = 'x';
    assert.deepEqual(await planPublish({ env: ghEnv(ws), inputs: inputs(out, { targets: ['npm'] }) }), {});
    // trusted publishing needs Node 22.14+
    delete process.env.NPM_TOKEN;
    Object.assign(process.env, { ACTIONS_ID_TOKEN_REQUEST_URL: 'http://x/oidc', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 't' });
    const oidcPlan = await planPublish({ env: ghEnv(ws), inputs: inputs(out, { targets: ['npm'] }) });
    assert.deepEqual(oidcPlan, compare(process.versions.node, '22.14.0') < 0 ? { 'node-version': '24' } : {});
  });
});
