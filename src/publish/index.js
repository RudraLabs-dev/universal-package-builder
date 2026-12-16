'use strict';
// mode: publish — take the package files a build produced (output-dir, usually
// filled by actions/download-artifact), check them against SHA256SUMS, and
// publish each one to the registry it belongs to.
const fs = require('fs');
const os = require('os');
const path = require('path');
const gha = require('../util/gha');
const fsx = require('../util/fsx');
const { compare } = require('../util/versions');
const { which } = require('../env');
const files = require('./files');
const T = require('./targets');
const { release } = require('./github');
const { redact } = require('./run');

/** Publishing order: registries first, the GitHub Release last. */
const TARGETS = [T.npm, T.pypi, T.nuget, T.rubygems, T.images, T.helm, release];
const BY_ID = Object.fromEntries(TARGETS.map((t) => [t.id, t]));

function withSlash(url) {
  return url.endsWith('/') ? url : `${url}/`;
}

/** A folder feed is made absolute: the clients run outside the workspace. URLs stay as they are. */
function feedPath(env, src) {
  return /^[a-z][a-z0-9+.-]+:\/\//i.test(src) ? src : path.resolve(env.workspace, src);
}

function readPublishInputs(env) {
  return {
    outputDir: path.resolve(env.workspace, gha.input('output-dir', '_packages')),
    targets: gha.listInput('publish-to').map((s) => s.toLowerCase()),
    dryRun: gha.boolInput('dry-run', false),
    skipExisting: gha.boolInput('skip-existing', true),
    failFast: gha.boolInput('fail-fast', true),
    githubToken: gha.input('github-token', ''),
    npmRegistry: withSlash(gha.input('npm-registry', 'https://registry.npmjs.org/')),
    npmTag: gha.input('npm-tag', ''),
    npmStage: gha.boolInput('npm-stage', false),
    pypiUrl: gha.input('pypi-url', 'https://upload.pypi.org/legacy/'),
    nugetSource: feedPath(env, gha.input('nuget-source', 'https://api.nuget.org/v3/index.json')),
    nugetUser: gha.input('nuget-user', ''),
    rubygemsHost: gha.input('rubygems-host', 'https://rubygems.org').replace(/\/+$/, ''),
    imagePrefix: gha.input('image-prefix', ''),
    imageTags: gha.listInput('image-tags'),
    chartPrefix: gha.input('chart-prefix', ''),
    releaseTag: gha.input('release-tag', ''),
  };
}

function selectedTargets(inputs) {
  if (!inputs.targets.length) throw new Error(`publish-to is empty: list where to publish, e.g. 'publish-to: npm, github-release' (choices: ${TARGETS.map((t) => t.id).join(', ')})`);
  const unknown = inputs.targets.filter((t) => !BY_ID[t]);
  if (unknown.length) throw new Error(`unknown publish-to target(s): ${unknown.join(', ')}. Choices: ${TARGETS.map((t) => t.id).join(', ')}`);
  return TARGETS.filter((t) => inputs.targets.includes(t.id));
}

const rel = (env, p) => fsx.toPosix(path.relative(env.workspace, p)) || '.';

/** Package files with what is inside them. Only .tgz files are opened when a target needs that. */
async function gather(env, inputs, targets, { hash = true } = {}) {
  if (!fsx.isDir(inputs.outputDir)) {
    throw new Error(`output-dir '${rel(env, inputs.outputDir)}' does not exist: download the build's artifact into it first (actions/download-artifact with path: ${rel(env, inputs.outputDir)})`);
  }
  const c = hash ? files.collect(inputs.outputDir) : { files: fsx.walkFiles(inputs.outputDir).filter((r) => !/(^|\/)(\.|SHA256SUMS$)/.test(r)).map((r) => ({ rel: r, abs: path.join(inputs.outputDir, r), name: path.posix.basename(r), size: fsx.stat(path.join(inputs.outputDir, r)).size })), mismatched: [], missing: [], unlisted: [] };
  const deep = targets.some((t) => ['npm', 'pypi', 'helm'].includes(t.id));
  for (const f of c.files) {
    f.info = !deep && /\.(tgz|tar\.gz)$/i.test(f.name) ? { kind: 'other' } : await files.inspect(f);
  }
  return c;
}

const KIND_TEXT = { npm: 'npm', wheel: 'wheel', sdist: 'sdist', nupkg: 'nupkg', snupkg: 'snupkg', gem: 'gem', image: 'image', chart: 'chart', other: 'other' };

function describeCredential(cred) {
  if (!cred || cred.kind === 'none') return 'none found';
  if (cred.kind === 'existing') return cred.from;
  return cred.from;
}

/** Toolchains the publish step needs; printed by the plan step and read by the setup steps. */
async function planPublish({ env, inputs }) {
  const targets = selectedTargets(inputs);
  if (!fsx.isDir(inputs.outputDir)) {
    gha.log.warn(`output-dir '${rel(env, inputs.outputDir)}' does not exist yet`);
    return {};
  }
  const c = await gather(env, inputs, targets, { hash: false });
  const has = (t) => targets.includes(t) && c.files.some((f) => t.wants(f.info));
  const plan = {};
  if (has(T.npm)) {
    // The plan step is not given the token; the publish step always has one (the job's GITHUB_TOKEN by default).
    const tokenless = T.npm.credential({ inputs: { ...inputs, githubToken: inputs.githubToken || 'github.token' } }).kind === 'oidc';
    if ((tokenless || inputs.npmStage) && compare(process.versions.node, '22.14.0') < 0) plan['node-version'] = '24';
  }
  if (has(T.pypi)) plan['python-version'] = '3.x';
  if (has(T.nuget) && !which('dotnet')) plan['dotnet-version'] = '10.0.x';
  if (has(T.rubygems) && !which('gem')) plan['ruby-version'] = 'ruby';
  if (has(T.helm) && !which('helm')) plan['setup-helm'] = 'true';
  const counts = {};
  for (const f of c.files) counts[f.info.kind] = (counts[f.info.kind] || 0) + 1;
  gha.log.info(`Found ${c.files.length} package file(s) in ${rel(env, inputs.outputDir)}: ${Object.entries(counts).map(([k, n]) => `${n} ${KIND_TEXT[k] || k}`).join(', ') || 'none'}`);
  gha.log.info(`Publishing to: ${targets.map((t) => `${t.id} (${c.files.filter((f) => t.wants(f.info)).length})`).join(', ')}`);
  const setups = Object.entries(plan);
  if (setups.length) gha.log.info(`Toolchain setup plan: ${setups.map(([k, v]) => `${k}=${v}`).join('  ')}`);
  return plan;
}

const ICON = { published: '✅', staged: '🕓', exists: '☑️', 'dry-run': '🧪', skipped: '⏭️', failed: '❌', 'not-run': '⏸️' };

async function publishAll({ env, inputs }) {
  const targets = selectedTargets(inputs);
  if (!inputs.dryRun && /^pull_request/.test(env.event)) {
    throw new Error(`refusing to publish from a ${env.event} event: publish from a push, release or workflow_dispatch run, or set dry-run: true`);
  }
  const runnerTemp = process.env.RUNNER_TEMP || os.tmpdir();
  fsx.mkdirp(runnerTemp);
  const tmp = fs.mkdtempSync(path.join(runnerTemp, 'upb-publish-'));
  const ctx = { env, inputs, tmp, runnerTemp, dryRun: inputs.dryRun, skipExisting: inputs.skipExisting };
  const results = [];
  let releaseUrl = '';
  try {
    const c = await gather(env, inputs, targets);
    if (c.mismatched.length) {
      throw new Error(`the checksum check failed, so nothing was published:\n  ${c.mismatched.join('\n  ')}`);
    }
    for (const m of c.missing) gha.log.warn(`SHA256SUMS lists ${m}, which is not in ${rel(env, inputs.outputDir)}`);
    if (c.unlisted.length) gha.log.info(`ℹ ${c.unlisted.length} file(s) are in no SHA256SUMS file and were not checked: ${c.unlisted.slice(0, 5).join(', ')}${c.unlisted.length > 5 ? ', …' : ''}`);
    const verified = c.files.length - c.unlisted.length;
    if (c.files.length) gha.log.info(`✔ ${verified} of ${c.files.length} file(s) match their SHA256SUMS line`);

    const work = targets.map((t) => ({ target: t, items: c.files.filter((f) => t.wants(f.info)) }));
    for (const w of work) if (!w.items.length) gha.log.warn(`publish-to has ${w.target.id}, but ${rel(env, inputs.outputDir)} holds no ${w.target.label} file`);
    if (!work.some((w) => w.items.length)) {
      throw new Error(`nothing to publish: ${rel(env, inputs.outputDir)} has no file for ${targets.map((t) => t.id).join(', ')} (${c.files.length} file(s) found)`);
    }

    let stop = false;
    for (const { target, items } of work) {
      if (!items.length) continue;
      const entry = (item, r) => ({
        target: target.id,
        file: item.rel,
        name: (item.info && item.info.name) || item.name,
        version: (item.info && item.info.version) || '',
        destination: r.destination || target.destination(ctx),
        status: r.status,
        detail: r.detail ? redact(r.detail) : '',
        url: r.url || '',
      });
      const out = [];
      await gha.group(`🚀 ${target.label} → ${target.destination(ctx)}${inputs.dryRun ? ' (dry run)' : ''}`, async () => {
        if (stop) {
          gha.log.info(`⏸️ not run: stopped after an earlier failure (fail-fast); ${items.length} file(s) left`);
          for (const item of items) out.push(entry(item, { status: 'not-run', detail: 'stopped after an earlier failure (fail-fast)' }));
          return;
        }
        gha.log.info(`credential: ${describeCredential(target.credential(ctx))}`);
        let st = null;
        try {
          st = await target.prepare(ctx);
        } catch (e) {
          gha.log.error(`${target.id}: ${redact(e.message)}`);
          for (const item of items) out.push(entry(item, { status: 'failed', detail: e.message }));
          if (inputs.failFast) stop = true;
          return;
        }
        try {
          for (const item of items) {
            if (stop) {
              out.push(entry(item, { status: 'not-run', detail: 'stopped after an earlier failure (fail-fast)' }));
              continue;
            }
            let r;
            try {
              r = await target.publish(item, st, ctx);
            } catch (e) {
              r = { status: 'failed', detail: e.message };
            }
            const e = entry(item, r);
            out.push(e);
            const what = `${e.name}${e.version ? ` ${e.version}` : ''}`;
            if (r.status === 'failed') {
              gha.log.error(`${target.id}: ${item.rel}: ${e.detail}`);
              if (inputs.failFast) stop = true;
            } else gha.log.info(`${ICON[r.status] || ''} ${what}: ${r.status}${e.detail ? ` (${e.detail})` : ''}`);
          }
          if (target.finish) {
            try {
              const f = await target.finish(st, ctx, out);
              if (f && f.url) releaseUrl = f.url;
              for (const x of (f && f.extra) || []) out.push({ name: x.file, version: '', destination: target.destination(ctx), detail: '', ...x });
            } catch (e) {
              gha.log.error(`${target.id}: ${redact(e.message)}`);
              out.push({ target: target.id, file: '', name: '', version: '', destination: target.destination(ctx), status: 'failed', detail: redact(e.message), url: '' });
              if (inputs.failFast) stop = true;
            }
          }
        } finally {
          if (target.cleanup) target.cleanup(st);
        }
      });
      results.push(...out);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    gha.setOutput('published', results);
    gha.setOutput('release-url', releaseUrl);
    writeSummary(results, inputs, releaseUrl);
  }

  const failed = results.filter((r) => r.status === 'failed');
  const done = (s) => results.filter((r) => r.status === s).length;
  gha.log.info(`\nPublish: ${done('published')} published, ${done('staged') ? `${done('staged')} staged, ` : ''}${done('exists')} already there, ${done('dry-run') ? `${done('dry-run')} dry-run, ` : ''}${failed.length} failed.`);
  if (failed.length) {
    gha.log.error(`Publishing failed for: ${[...new Set(failed.map((r) => `${r.target}:${r.name || r.file}`))].join(', ')}`);
    process.exitCode = 1;
  }
  return { results, releaseUrl };
}

function writeSummary(results, inputs, releaseUrl) {
  if (!results.length) return;
  const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const rows = results.map((r) => {
    const name = r.url ? `[${cell(r.name)}](${r.url})` : cell(r.name);
    const detail = r.detail ? `<br><sub>${cell(r.detail).slice(0, 300)}</sub>` : '';
    return `| ${r.target} | ${name} | ${cell(r.version)} | \`${cell(r.destination)}\` | ${ICON[r.status] || ''} ${r.status}${detail} |`;
  });
  gha.summary([
    `### Publish results${inputs.dryRun ? ' (dry run: nothing was uploaded)' : ''}`,
    '',
    '| Target | Package | Version | Destination | Result |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    releaseUrl ? `Release: ${releaseUrl}\n` : '',
  ].join('\n'));
}

module.exports = { publishAll, planPublish, readPublishInputs, TARGETS };
