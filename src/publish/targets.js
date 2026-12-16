'use strict';
// Publishers for registries that have an official client: npm, PyPI (twine),
// NuGet (dotnet), RubyGems (gem), OCI images (docker/podman) and Helm charts.
// Each target: {id, label, wants(info), destination(ctx), credential(ctx),
// prepare(ctx) -> state, publish(item, state, ctx) -> result, cleanup(state)}.
const fs = require('fs');
const path = require('path');
const fsx = require('../util/fsx');
const { compare } = require('../util/versions');
const { run, cleanEnv, addSecret, tail, venvPython } = require('./run');
const oidc = require('./oidc');
const { which } = require('../env');

// The registry clients this action installs when the runner's own is missing or too old.
const NPM_PIN = '11.21.3'; // trusted publishing needs 11.5.1+, `npm stage publish` 11.15.0+
const TWINE_PIN = '7.0.0';

const isWin = process.platform === 'win32';
const envOf = (...names) => {
  for (const n of names) if (process.env[n] && process.env[n].trim()) return { name: n, value: process.env[n].trim() };
  return null;
};
const isPrerelease = (v) => /^v?\d+(\.\d+)*-[0-9A-Za-z.-]+/.test(String(v || ''));
const hostOf = (url) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
};
const owner = () => (process.env.GITHUB_REPOSITORY_OWNER || (process.env.GITHUB_REPOSITORY || '').split('/')[0] || '').toLowerCase();
const ok = (status, extra = {}) => ({ status, ...extra });
const failed = (detail) => ({ status: 'failed', detail });

function token(cred) {
  if (cred && cred.value) addSecret(cred.value);
  return cred ? cred.value : '';
}

function need(tool, what) {
  const found = Array.isArray(tool) ? tool.map((t) => which(t)).find(Boolean) : which(tool);
  if (!found) throw new Error(`${Array.isArray(tool) ? tool.join(' or ') : tool} is not on PATH; it is needed to publish ${what}`);
  return found;
}

function noCredential(what, how) {
  return new Error(`no credential for ${what}: ${how}`);
}

// ------------------------------------------------------------------ npm

/** `//host/path/` key that npm uses for registry-scoped settings. */
function nerfDart(registry) {
  const u = new URL(registry);
  return `//${u.host}${u.pathname.replace(/\/?$/, '/')}`;
}

async function cliVersion(cmd, env, cwd) {
  const r = await run(cmd[0], [...cmd.slice(1), '--version'], { env, cwd, quiet: true, label: `${path.basename(cmd[cmd.length - 1])} --version` });
  return r.ok ? r.stdout.trim().split(/\s+/).pop() : null;
}

const npm = {
  id: 'npm',
  label: 'npm',
  wants: (i) => i.kind === 'npm',
  destination: (ctx) => ctx.inputs.npmRegistry,
  credential(ctx) {
    const t = envOf('NODE_AUTH_TOKEN', 'NPM_TOKEN');
    if (t) return { kind: 'token', from: t.name, value: t.value };
    if (hostOf(ctx.inputs.npmRegistry) === 'npm.pkg.github.com' && ctx.inputs.githubToken) return { kind: 'token', from: 'github-token', value: ctx.inputs.githubToken };
    if (oidc.available()) return { kind: 'oidc', from: 'trusted publishing (OIDC)' };
    return { kind: 'none' };
  },
  async prepare(ctx) {
    const cred = this.credential(ctx);
    if (cred.kind === 'none' && !ctx.dryRun) {
      throw noCredential('npm', 'set NODE_AUTH_TOKEN or NPM_TOKEN, or give the job `permissions: id-token: write` and add this workflow as a trusted publisher of the package on npmjs.com');
    }
    const dir = path.join(ctx.tmp, 'npm');
    fsx.mkdirp(dir);
    const rc = path.join(dir, '.npmrc');
    const lines = [`registry=${ctx.inputs.npmRegistry}`];
    if (cred.kind === 'token') lines.push(`${nerfDart(ctx.inputs.npmRegistry)}:_authToken=\${UPB_NPM_TOKEN}`);
    fs.writeFileSync(rc, lines.join('\n') + '\n', { mode: 0o600 });
    // npm tries OIDC first when the job can mint an ID token, and needs it for provenance either way.
    const env = cleanEnv(
      { NPM_CONFIG_USERCONFIG: rc, UPB_NPM_TOKEN: token(cred), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' },
      ['ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'UPB_NPM_TOKEN'],
    );
    let cmd = [need('npm', 'npm packages')];
    const have = await cliVersion(cmd, env, ctx.tmp);
    const min = ctx.inputs.npmStage ? '11.15.0' : cred.kind === 'oidc' ? '11.5.1' : null;
    if (min && (!have || compare(have, min) < 0)) {
      const nodeVer = process.versions.node;
      if (compare(nodeVer, '20.17.0') < 0) throw new Error(`npm ${min}+ is needed (${ctx.inputs.npmStage ? 'npm-stage' : 'trusted publishing'}), and it does not run on Node ${nodeVer}: set up Node 24 before this step`);
      console.log(`npm ${have || '(none)'} is older than ${min}; installing npm ${NPM_PIN} for this step only`);
      const prefix = path.join(dir, 'cli');
      const r = await run(cmd[0], ['install', '--prefix', prefix, '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error', `npm@${NPM_PIN}`], { cwd: ctx.tmp, env });
      if (!r.ok) throw new Error(`could not install npm ${NPM_PIN}: ${tail(r)}`);
      cmd = [process.execPath, path.join(prefix, 'node_modules', 'npm', 'bin', 'npm-cli.js')];
    }
    if (cred.kind === 'oidc' && compare(process.versions.node, '22.14.0') < 0) {
      throw new Error(`npm trusted publishing needs Node 22.14 or later; this job runs Node ${process.versions.node}. Keep setup-toolchains on (it then sets up Node 24) or set up Node before this step`);
    }
    return { cmd, env, cred };
  },
  async versions(st, name, registry, ctx) {
    const r = await run(st.cmd[0], [...st.cmd.slice(1), 'view', name, 'versions', '--json', '--registry', registry], { cwd: ctx.tmp, env: st.env, quiet: true, label: `npm view ${name} versions --registry ${registry}` });
    if (!r.ok) return [];
    try {
      const v = JSON.parse(r.stdout);
      return Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
    } catch {
      return [];
    }
  },
  async publish(item, st, ctx) {
    const { name, version, publishConfig } = item.info;
    if (item.info.private) return ok('skipped', { detail: '"private": true in package.json' });
    // npm publishes to publishConfig.registry when it is set; the credential is for npm-registry.
    if (publishConfig.registry && nerfDart(publishConfig.registry) !== nerfDart(ctx.inputs.npmRegistry)) {
      return failed(`package.json sends ${name} to ${publishConfig.registry} (publishConfig.registry), but npm-registry is ${ctx.inputs.npmRegistry}: publish it in a step with npm-registry: ${publishConfig.registry}`);
    }
    const registry = ctx.inputs.npmRegistry;
    const published = await this.versions(st, name, registry, ctx);
    if (published.includes(version)) return ctx.skipExisting ? ok('exists') : failed(`${name}@${version} is already published`);
    let tag = ctx.inputs.npmTag || publishConfig.tag || '';
    if (!tag && isPrerelease(version)) tag = 'next';
    if (!tag) {
      const newer = published.filter((v) => !isPrerelease(v)).find((v) => compare(v, version) > 0);
      if (newer) return failed(`npm moves "latest" only forward and ${newer} is newer than ${version}: set npm-tag (for example npm-tag: v${version.split('.')[0]}) to publish an older line`);
    }
    const args = [...(ctx.inputs.npmStage ? ['stage', 'publish'] : ['publish']), item.abs, ...(tag ? ['--tag', tag] : []), ...(ctx.dryRun ? ['--dry-run'] : [])];
    const r = await run(st.cmd[0], [...st.cmd.slice(1), ...args], { env: st.env, cwd: ctx.tmp, label: `npm ${args.join(' ')}` });
    if (!r.ok) {
      if (/cannot publish over the previously published version|EPUBLISHCONFLICT/i.test(r.output)) return ctx.skipExisting ? ok('exists') : failed(`${name}@${version} is already published`);
      return failed(tail(r));
    }
    const url = hostOf(registry) === 'registry.npmjs.org' ? `https://www.npmjs.com/package/${name}/v/${version}` : '';
    return ok(ctx.dryRun ? 'dry-run' : ctx.inputs.npmStage ? 'staged' : 'published', { detail: tag ? `dist-tag ${tag}` : '', url });
  },
};

// ------------------------------------------------------------------ PyPI

function pythonExe() {
  const order = isWin ? ['python', 'py', 'python3'] : ['python3', 'python'];
  return order.map((t) => which(t)).find(Boolean) || null;
}

const pypi = {
  id: 'pypi',
  label: 'PyPI',
  wants: (i) => i.kind === 'wheel' || i.kind === 'sdist',
  destination: (ctx) => ctx.inputs.pypiUrl,
  credential() {
    const t = envOf('PYPI_TOKEN', 'PYPI_API_TOKEN', 'TWINE_PASSWORD');
    if (t) return { kind: 'token', from: t.name, value: t.value, user: t.name === 'TWINE_PASSWORD' && envOf('TWINE_USERNAME') ? envOf('TWINE_USERNAME').value : '__token__' };
    if (oidc.available()) return { kind: 'oidc', from: 'trusted publishing (OIDC)' };
    return { kind: 'none' };
  },
  async prepare(ctx) {
    const cred = this.credential(ctx);
    if (cred.kind === 'none' && !ctx.dryRun) {
      throw noCredential('PyPI', 'set PYPI_TOKEN, or give the job `permissions: id-token: write` and add this workflow as a trusted publisher of the project on PyPI');
    }
    const python = pythonExe();
    if (!python) throw new Error('Python is not on PATH; it is needed to run twine (keep setup-toolchains on, or set up Python before this step)');
    // One venv per job, reused by later publish steps.
    const venv = path.join(ctx.runnerTemp, `upb-twine-${TWINE_PIN}`);
    const vpy = venvPython(venv);
    const env = cleanEnv({ PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONUTF8: '1' });
    if (!fsx.isFile(vpy)) {
      const r = await run(python, ['-m', 'venv', venv], { cwd: ctx.tmp, env });
      if (!r.ok) throw new Error(`could not create a virtual environment for twine: ${tail(r)}`);
    }
    const ver = await run(vpy, ['-m', 'twine', '--version'], { cwd: ctx.tmp, env, quiet: true, label: 'twine --version' });
    if (!ver.ok || !ver.stdout.includes(`twine version ${TWINE_PIN}`)) {
      const r = await run(vpy, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--quiet', `twine==${TWINE_PIN}`], { cwd: ctx.tmp, env });
      if (!r.ok) throw new Error(`could not install twine ${TWINE_PIN}: ${tail(r)}`);
    }
    let password = token(cred);
    if (cred.kind === 'oidc' && !ctx.dryRun) password = await oidc.pypiToken(ctx.inputs.pypiUrl);
    // COLUMNS: twine's messages are wrapped at the terminal width, 80 without a terminal.
    return { vpy, cred, env: { ...env, TWINE_USERNAME: cred.user || '__token__', TWINE_PASSWORD: password, TWINE_NON_INTERACTIVE: '1', COLUMNS: '200' } };
  },
  async publish(item, st, ctx) {
    const check = await run(st.vpy, ['-m', 'twine', 'check', item.abs], { cwd: ctx.tmp, env: st.env, label: `twine check ${item.name}` });
    if (!check.ok) return failed(`twine check: ${tail(check)}`);
    if (ctx.dryRun) return ok('dry-run');
    // twine takes --skip-existing for PyPI and TestPyPI only. Other indexes answer a duplicate with
    // 409, or 400 and a message in the body, which twine prints with --verbose (password hidden).
    const isPypi = /(^|\.)pypi\.org$/.test(hostOf(ctx.inputs.pypiUrl));
    const flags = isPypi ? (ctx.skipExisting ? ['--skip-existing'] : []) : ['--verbose'];
    const args = ['-m', 'twine', 'upload', '--non-interactive', '--disable-progress-bar', ...flags, '--repository-url', ctx.inputs.pypiUrl, item.abs];
    const r = await run(st.vpy, args, { cwd: ctx.tmp, env: st.env, label: `twine ${args.slice(2).join(' ')}` });
    if (!r.ok) {
      if (!isPypi && /\b409\b|already exist/i.test(r.output)) return ctx.skipExisting ? ok('exists') : failed(`${item.name} is already on the index`);
      return failed(tail(r));
    }
    if (/Skipping .* already exist/i.test(r.output)) return ok('exists');
    const { name, version } = item.info;
    const url = isPypi && name && version ? `https://${hostOf(ctx.inputs.pypiUrl).replace(/^upload\./, '')}/project/${name}/${version}/` : '';
    return ok('published', { url });
  },
};

// ------------------------------------------------------------------ NuGet

const isNugetOrg = (src) => /(^|\.)nuget\.org$/.test(hostOf(src));
const isRemoteFeed = (src) => /^https?:/i.test(src);

/** NuGet's normalized form of a version: 1.0 -> 1.0.0, 1.0.0.0 -> 1.0.0, no build metadata. */
function nugetVersion(v) {
  const [core, ...pre] = String(v).split('+')[0].split('-');
  const parts = core.split('.').map((x) => (/^\d+$/.test(x) ? String(Number(x)) : x));
  while (parts.length < 3) parts.push('0');
  if (parts.length === 4 && parts[3] === '0') parts.pop();
  return [parts.join('.'), ...pre].join('-');
}

/**
 * The file of a package version in a folder feed, or null: flat (`<Id>.<version>.nupkg`, what
 * `nuget push` writes into an empty or flat folder) or hierarchical (`<id>/<version>/<id>.<version>.nupkg`).
 * A flat folder overwrites on push and ignores --skip-duplicate, so this is looked up first.
 */
function inFolderFeed(src, id, version) {
  const root = /^file:/i.test(src) ? require('url').fileURLToPath(src) : src;
  let entries;
  try {
    entries = fs.readdirSync(root);
  } catch {
    return null;
  }
  const lid = id.toLowerCase();
  for (const v of new Set([version, nugetVersion(version)].map((x) => x.toLowerCase()))) {
    const want = `${lid}.${v}.nupkg`;
    const flat = entries.find((e) => e.toLowerCase() === want);
    if (flat) return path.join(root, flat);
    const nested = path.join(root, lid, v, want);
    if (fs.existsSync(nested)) return nested;
  }
  return null;
}

const nuget = {
  id: 'nuget',
  label: 'NuGet',
  wants: (i) => i.kind === 'nupkg',
  destination: (ctx) => ctx.inputs.nugetSource,
  credential(ctx) {
    const src = ctx.inputs.nugetSource;
    const t = envOf('NUGET_API_KEY');
    if (t) return { kind: 'token', from: t.name, value: t.value };
    if (hostOf(src) === 'nuget.pkg.github.com' && ctx.inputs.githubToken) return { kind: 'token', from: 'github-token', value: ctx.inputs.githubToken };
    if (isNugetOrg(src) && ctx.inputs.nugetUser && oidc.available()) return { kind: 'oidc', from: `trusted publishing (OIDC) as ${ctx.inputs.nugetUser}` };
    if (!isRemoteFeed(src)) return { kind: 'local', from: 'local feed' };
    return { kind: 'none' };
  },
  async prepare(ctx) {
    const cred = this.credential(ctx);
    if (cred.kind === 'none' && !ctx.dryRun) {
      const how = isNugetOrg(ctx.inputs.nugetSource)
        ? 'set NUGET_API_KEY, or set nuget-user and give the job `permissions: id-token: write` with a trusted publishing policy on nuget.org'
        : 'set NUGET_API_KEY';
      throw noCredential('NuGet', how);
    }
    const dotnet = ctx.dryRun ? which('dotnet') : need('dotnet', 'NuGet packages');
    let key = token(cred);
    if (cred.kind === 'oidc' && !ctx.dryRun) key = await oidc.nugetToken({ user: ctx.inputs.nugetUser });
    return { dotnet, key, env: cleanEnv({ DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' }) };
  },
  async publish(item, st, ctx) {
    const { name, version } = item.info;
    if (!isRemoteFeed(ctx.inputs.nugetSource) && name && version && inFolderFeed(ctx.inputs.nugetSource, name, version)) {
      return ctx.skipExisting ? ok('exists') : failed(`${name} ${version} is already in ${ctx.inputs.nugetSource}`);
    }
    if (ctx.dryRun) return ok('dry-run');
    const args = ['nuget', 'push', item.abs, '--source', ctx.inputs.nugetSource, ...(st.key ? ['--api-key', st.key] : []), ...(ctx.skipExisting ? ['--skip-duplicate'] : [])];
    const r = await run(st.dotnet, args, { cwd: ctx.tmp, env: st.env });
    if (!r.ok) return /\b409\b|already exists/i.test(r.output) ? failed(`${item.info.name} ${item.info.version} is already on the feed`) : failed(tail(r));
    if (/\b409\b|already exists|Conflict/i.test(r.output)) return ok('exists');
    return ok('published', { url: isNugetOrg(ctx.inputs.nugetSource) && name ? `https://www.nuget.org/packages/${name}/${version}` : '' });
  },
};

// ------------------------------------------------------------------ RubyGems

const rubygems = {
  id: 'rubygems',
  label: 'RubyGems',
  wants: (i) => i.kind === 'gem',
  destination: (ctx) => ctx.inputs.rubygemsHost,
  credential() {
    const t = envOf('GEM_HOST_API_KEY', 'RUBYGEMS_API_KEY');
    if (t) return { kind: 'token', from: t.name, value: t.value };
    if (oidc.available()) return { kind: 'oidc', from: 'trusted publishing (OIDC)' };
    return { kind: 'none' };
  },
  async prepare(ctx) {
    const cred = this.credential(ctx);
    if (cred.kind === 'none' && !ctx.dryRun) {
      throw noCredential('RubyGems', 'set GEM_HOST_API_KEY, or give the job `permissions: id-token: write` and add this workflow as a trusted publisher of the gem');
    }
    const gem = ctx.dryRun ? which(isWin ? 'gem.cmd' : 'gem') || which('gem') : need(isWin ? ['gem.cmd', 'gem'] : 'gem', 'gems');
    let key = token(cred);
    if (cred.kind === 'oidc' && !ctx.dryRun) key = await oidc.rubygemsToken(ctx.inputs.rubygemsHost);
    return { gem, env: cleanEnv({ GEM_HOST_API_KEY: key }) };
  },
  async exists(host, { name, version, platform }) {
    if (!name || !version) return false;
    try {
      const res = await fetch(new URL(`/api/v1/versions/${encodeURIComponent(name)}.json`, host), { signal: AbortSignal.timeout(30000) });
      if (!res.ok) return false;
      const list = await res.json();
      return Array.isArray(list) && list.some((v) => v.number === version && (v.platform || 'ruby') === (platform || 'ruby'));
    } catch {
      return false;
    }
  },
  async publish(item, st, ctx) {
    const host = ctx.inputs.rubygemsHost;
    if (await this.exists(host, item.info)) return ctx.skipExisting ? ok('exists') : failed(`${item.info.name} ${item.info.version} is already on ${hostOf(host)}`);
    if (ctx.dryRun) return ok('dry-run');
    const r = await run(st.gem, ['push', item.abs, '--host', host], { cwd: ctx.tmp, env: st.env });
    if (!r.ok) {
      if (/Repushing of gem versions is not allowed/i.test(r.output)) return ctx.skipExisting ? ok('exists') : failed(`${item.info.name} ${item.info.version} is already published`);
      return failed(tail(r));
    }
    const { name, version } = item.info;
    return ok('published', { url: hostOf(host) === 'rubygems.org' && name ? `https://rubygems.org/gems/${name}/versions/${version}` : '' });
  },
};

// ------------------------------------------------------------------ OCI (images, charts)

/** Registry host of an image prefix: `ghcr.io/acme` -> ghcr.io, `acme` -> docker.io. */
function registryHost(prefix) {
  const first = prefix.split('/')[0];
  return first.includes('.') || first.includes(':') || first === 'localhost' ? first.toLowerCase() : 'docker.io';
}
const isLocalRegistry = (host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);

function ociCredential(ctx, prefix) {
  const host = registryHost(prefix);
  const user = envOf('REGISTRY_USERNAME');
  const pass = envOf('REGISTRY_PASSWORD');
  if (user && pass) return { kind: 'login', from: 'REGISTRY_USERNAME/REGISTRY_PASSWORD', user: user.value, value: pass.value, host };
  if (host === 'ghcr.io' && ctx.inputs.githubToken) return { kind: 'login', from: 'github-token', user: process.env.GITHUB_ACTOR || owner() || 'github-actions', value: ctx.inputs.githubToken, host };
  return { kind: 'existing', from: `the runner's own ${host} login`, host };
}

function splitRef(ref) {
  const at = ref.lastIndexOf(':');
  const slash = ref.lastIndexOf('/');
  return at > slash ? { repo: ref.slice(0, at), tag: ref.slice(at + 1) } : { repo: ref, tag: 'latest' };
}

const imagePrefix = (ctx) => (ctx.inputs.imagePrefix || (owner() ? `ghcr.io/${owner()}` : '')).replace(/\/+$/, '').toLowerCase();
const chartPrefix = (ctx) => (ctx.inputs.chartPrefix || (owner() ? `ghcr.io/${owner()}/charts` : '')).replace(/^oci:\/\//, '').replace(/\/+$/, '').toLowerCase();

const images = {
  id: 'images',
  label: 'Container images',
  wants: (i) => i.kind === 'image',
  destination: (ctx) => imagePrefix(ctx),
  credential: (ctx) => ociCredential(ctx, imagePrefix(ctx)),
  /** Source ref -> target refs for one tarball. */
  targets(item, ctx) {
    const prefix = imagePrefix(ctx);
    const pairs = [];
    for (const src of item.info.tags || []) {
      const { repo, tag } = splitRef(src);
      const name = repo.split('/').pop().toLowerCase();
      pairs.push({ src, dst: `${prefix}/${name}:${tag}` });
    }
    if (pairs.length) {
      const name = splitRef(pairs[0].src).repo.split('/').pop().toLowerCase();
      for (const extra of ctx.inputs.imageTags) pairs.push({ src: pairs[0].src, dst: `${prefix}/${name}:${extra}` });
    }
    return pairs.filter((p, i) => pairs.findIndex((q) => q.dst === p.dst) === i);
  },
  async prepare(ctx) {
    const prefix = imagePrefix(ctx);
    if (!prefix) throw new Error('image-prefix is not set and the repository owner is unknown');
    const cred = this.credential(ctx);
    const engine = ctx.dryRun ? which('docker') || which('podman') : need(['docker', 'podman'], 'container images');
    const podman = !!engine && /podman(\.exe)?$/i.test(engine);
    const extra = {};
    let cfgDir = null;
    if (cred.kind === 'login' && !ctx.dryRun) {
      // A private credential store for this step: the runner's docker config is left alone.
      cfgDir = fs.mkdtempSync(path.join(ctx.tmp, 'oci-'));
      if (podman) extra.REGISTRY_AUTH_FILE = path.join(cfgDir, 'auth.json');
      else extra.DOCKER_CONFIG = cfgDir;
    }
    const env = cleanEnv(extra);
    if (cfgDir) {
      addSecret(cred.value);
      const r = await run(engine, ['login', cred.host, '--username', cred.user, '--password-stdin'], { cwd: ctx.tmp, env, input: cred.value });
      if (!r.ok) throw new Error(`login to ${cred.host} failed: ${tail(r)}${cred.from === 'github-token' ? ' (the job needs `permissions: packages: write`)' : ''}`);
    }
    return { engine, env, cfgDir, seen: new Map() };
  },
  async publish(item, st, ctx) {
    const pairs = this.targets(item, ctx);
    if (!pairs.length) return failed('the tarball holds no tagged image (save it with `docker save name:tag`)');
    for (const p of pairs) {
      const other = st.seen.get(p.dst);
      if (other) return failed(`${p.dst} would also be pushed from ${other}: images built on several runners need distinct tags (multi-platform manifests are not built)`);
      st.seen.set(p.dst, item.rel);
    }
    const destination = pairs.map((p) => p.dst).join(', ');
    if (ctx.dryRun) return ok('dry-run', { destination });
    const load = await run(st.engine, ['load', '-i', item.abs], { cwd: ctx.tmp, env: st.env });
    if (!load.ok) return failed(`load: ${tail(load)}`);
    for (const p of pairs) {
      const t = await run(st.engine, ['tag', p.src, p.dst], { cwd: ctx.tmp, env: st.env });
      if (!t.ok) return failed(`tag ${p.dst}: ${tail(t)}`);
      const r = await run(st.engine, ['push', p.dst], { cwd: ctx.tmp, env: st.env });
      if (!r.ok) return failed(`push ${p.dst}: ${tail(r)}`);
    }
    return ok('published', { destination, url: registryHost(imagePrefix(ctx)) === 'ghcr.io' ? `https://${pairs[0].dst.split(':')[0]}` : '' });
  },
  cleanup(st) {
    if (st && st.cfgDir) fs.rmSync(st.cfgDir, { recursive: true, force: true });
  },
};

const helm = {
  id: 'helm',
  label: 'Helm charts',
  wants: (i) => i.kind === 'chart',
  destination: (ctx) => `oci://${chartPrefix(ctx)}`,
  credential: (ctx) => ociCredential(ctx, chartPrefix(ctx)),
  async prepare(ctx) {
    const prefix = chartPrefix(ctx);
    if (!prefix) throw new Error('chart-prefix is not set and the repository owner is unknown');
    const cred = this.credential(ctx);
    const bin = ctx.dryRun ? which('helm') : need('helm', 'Helm charts');
    const extra = {};
    let cfgDir = null;
    if (cred.kind === 'login' && !ctx.dryRun) {
      cfgDir = fs.mkdtempSync(path.join(ctx.tmp, 'helm-'));
      extra.HELM_REGISTRY_CONFIG = path.join(cfgDir, 'registry.json');
    }
    const env = cleanEnv(extra);
    if (cfgDir) {
      addSecret(cred.value);
      const r = await run(bin, ['registry', 'login', cred.host, '--username', cred.user, '--password-stdin'], { cwd: ctx.tmp, env, input: cred.value });
      if (!r.ok) throw new Error(`helm registry login to ${cred.host} failed: ${tail(r)}${cred.from === 'github-token' ? ' (the job needs `permissions: packages: write`)' : ''}`);
    }
    return { bin, env, cfgDir, plain: isLocalRegistry(registryHost(prefix)) };
  },
  async publish(item, st, ctx) {
    const prefix = chartPrefix(ctx);
    const { name, version } = item.info;
    const destination = `oci://${prefix}/${name}:${version}`;
    const plain = st.plain ? ['--plain-http'] : [];
    // A registry takes a second push of a tag and moves it, but a chart version is meant to
    // stay as it was published: look first, like the package registries do on their own.
    if (st.bin && name && version) {
      const ref = `oci://${prefix}/${name}`;
      const have = await run(st.bin, ['show', 'chart', ref, '--version', version, ...plain], { cwd: ctx.tmp, env: st.env, quiet: true, label: ['helm show chart', ref, '--version', version, ...plain].join(' ') });
      if (have.ok) return ctx.skipExisting ? ok('exists', { destination }) : failed(`${name} ${version} is already in oci://${prefix}`);
    }
    if (ctx.dryRun) return ok('dry-run', { destination });
    const r = await run(st.bin, ['push', item.abs, `oci://${prefix}`, ...plain], { cwd: ctx.tmp, env: st.env });
    if (!r.ok) return failed(tail(r));
    return ok('published', { destination });
  },
  cleanup(st) {
    if (st && st.cfgDir) fs.rmSync(st.cfgDir, { recursive: true, force: true });
  },
};

module.exports = { npm, pypi, nuget, rubygems, images, helm, registryHost, nerfDart, splitRef, isPrerelease, nugetVersion, inFolderFeed, NPM_PIN, TWINE_PIN };
