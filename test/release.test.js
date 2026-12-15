'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parse, plan } = require('../scripts/release-plan');

const onMain = { branches: ['main'] };

test('release plan: tag format', () => {
  assert.deepEqual(parse('v1.2.3'), { tag: 'v1.2.3', major: 1, minor: 2, patch: 3, pre: null });
  assert.equal(parse('v2.0.0-rc.1').pre, 'rc.1');
  for (const bad of ['1.2.3', 'v1', 'v1.2', 'v01.2.3', 'v1.2.3-', 'v1.2.3+build', 'release-1']) {
    assert.equal(parse(bad), null, bad);
    assert.throws(() => plan(bad, onMain), /not a release tag/);
  }
});

test('release plan: first release and later releases on main', () => {
  assert.deepEqual(plan('v1.0.0', { tags: ['v1.0.0'], ...onMain }), {
    version: '1.0.0', major: 'v1', prerelease: false, moveMajor: true, latest: true, notesStartTag: '',
  });
  const p = plan('v1.10.0', { tags: ['v1.0.0', 'v1.9.0', 'v1.10.0'], ...onMain });
  assert.equal(p.notesStartTag, 'v1.9.0'); // numeric, not string, order
  assert.ok(p.moveMajor && p.latest);
  // The floating tag v1 itself is not a release and is ignored.
  assert.ok(plan('v1.1.0', { tags: ['v1', 'v1.0.0', 'v1.1.0'], ...onMain }).moveMajor);
});

test('release plan: prereleases move nothing', () => {
  const p = plan('v2.0.0-rc.1', { tags: ['v1.4.0', 'v2.0.0-rc.1'], ...onMain });
  assert.deepEqual(p, {
    version: '2.0.0-rc.1', major: 'v2', prerelease: true, moveMajor: false, latest: false, notesStartTag: '',
  });
  // A prerelease does not count as the previous release of the final one.
  assert.equal(plan('v2.0.0', { tags: ['v1.4.0', 'v2.0.0-rc.1', 'v2.0.0'], ...onMain }).notesStartTag, '');
});

test('release plan: v1 maintenance after v2', () => {
  const tags = ['v1.4.0', 'v2.0.0', 'v1.4.1'];
  const p = plan('v1.4.1', { tags, branches: ['releases/v1'] });
  assert.equal(p.major, 'v1');
  assert.equal(p.moveMajor, true, 'v1 follows its newest patch');
  assert.equal(p.latest, false, 'v2.0.0 stays Latest');
  assert.equal(p.notesStartTag, 'v1.4.0');

  assert.throws(() => plan('v1.4.1', { tags, branches: ['main'] }), /not on releases\/v1/);
  assert.throws(() => plan('v1.4.1', { tags, branches: [] }), /not on releases\/v1/);
  // v2 work may also be tagged from a releases/v2 branch.
  assert.ok(plan('v2.0.1', { tags: [...tags, 'v2.0.1'], branches: ['releases/v2'] }).moveMajor);
});

test('release plan: a late patch to an older minor leaves the major tag alone', () => {
  const p = plan('v1.2.5', { tags: ['v1.2.4', 'v1.3.0', 'v1.2.5'], branches: ['releases/v1'] });
  assert.equal(p.moveMajor, false);
  assert.equal(p.latest, false);
  assert.equal(p.notesStartTag, 'v1.2.4');
});

test('release plan: the default branch name is configurable', () => {
  assert.throws(() => plan('v1.0.0', { tags: [], branches: ['master'] }), /not on main or releases\/v1/);
  assert.ok(plan('v1.0.0', { tags: [], branches: ['master'], defaultBranch: 'master' }).moveMajor);
});

test('release plan: CLI against a real clone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upb-release-'));
  const g = (cwd, ...args) => execFileSync('git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main',
      '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'push.negotiate=false', ...args],
    { cwd, encoding: 'utf8' }).trim();
  try {
    const origin = path.join(root, 'origin.git');
    const work = path.join(root, 'work');
    g(root, 'init', '--bare', origin);
    g(root, 'init', work);
    g(work, 'commit', '--allow-empty', '-m', 'one');
    g(work, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0'); // annotated: the plan must resolve the commit
    g(work, 'branch', 'releases/v1');
    g(work, 'commit', '--allow-empty', '-m', 'two');
    g(work, 'tag', 'v2.0.0');
    g(work, 'checkout', '-q', 'releases/v1');
    g(work, 'commit', '--allow-empty', '-m', 'fix');
    g(work, 'tag', 'v1.0.1');
    g(work, 'remote', 'add', 'origin', origin);
    g(work, 'push', '-q', 'origin', 'main', 'releases/v1', '--tags');

    const clone = path.join(root, 'clone');
    g(root, 'clone', '-q', origin, clone);
    const out = path.join(root, 'out.txt');
    const run = (tag) => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'release-plan.js'), tag],
      { cwd: clone, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out, DEFAULT_BRANCH: 'main' } });

    run('v1.0.1');
    const outputs = Object.fromEntries(fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => l.split('=')));
    assert.equal(outputs.sha, g(clone, 'rev-parse', 'origin/releases/v1'));
    assert.equal(outputs.major, 'v1');
    assert.equal(outputs['move-major'], 'true');
    assert.equal(outputs.latest, 'false');
    assert.equal(outputs['notes-start-tag'], 'v1.0.0');
    assert.equal(g(clone, 'rev-parse', 'v1.0.0^{commit}'), g(clone, 'rev-list', '--max-parents=0', 'HEAD'));

    // A v1 tag on main after v2 exists is refused, with a non-zero exit.
    g(clone, 'tag', 'v1.0.2', 'origin/main');
    assert.throws(() => run('v1.0.2'), (err) => err.status === 1 && /not on releases\/v1/.test(err.stderr));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
