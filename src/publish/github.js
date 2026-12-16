'use strict';
// GitHub Releases through the REST API (no gh CLI needed). A release that does
// not exist yet is created as a draft, filled, then published, so a failed
// upload never leaves a half-filled public release (and immutable releases work).
const fs = require('fs');
const path = require('path');
const { addSecret } = require('./run');
const { isPrerelease } = require('./targets');

const TIMEOUT = 60 * 1000;
const UPLOAD_TIMEOUT = 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function client(ctx) {
  const base = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const token = ctx.inputs.githubToken;
  addSecret(token);
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'universal-package-builder',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  async function call(method, url, body) {
    const res = await fetch(/^https?:/.test(url) ? url : `${base}${url}`, {
      method,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const msg = json && json.message ? json.message : text.slice(0, 200);
      const errs = json && Array.isArray(json.errors) ? json.errors.map((e) => e.code || e.message).filter(Boolean).join(', ') : '';
      throw new HttpError(res.status, `${method} ${url.replace(base, '')}: HTTP ${res.status} ${msg}${errs ? ` (${errs})` : ''}`);
    }
    return json;
  }
  async function upload(uploadUrl, file, name) {
    const url = `${uploadUrl.replace(/\{.*\}$/, '')}?name=${encodeURIComponent(name)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(fs.statSync(file).size) },
      body: fs.createReadStream(file),
      duplex: 'half',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const already = res.status === 422 && /already_exists/.test(text);
      const e = new HttpError(res.status, already ? 'an asset with this name is already in the release' : `upload: HTTP ${res.status} ${(json && json.message) || text.slice(0, 200)}`);
      e.exists = already;
      throw e;
    }
    return json;
  }
  return { call, upload };
}

const digestOf = (asset) => (asset && typeof asset.digest === 'string' && asset.digest.startsWith('sha256:') ? asset.digest.slice(7).toLowerCase() : null);

const release = {
  id: 'github-release',
  label: 'GitHub Release',
  /** Every package file except container image tarballs (push those with `images`). */
  wants: (i) => i.kind !== 'image',
  tag: (ctx) => ctx.inputs.releaseTag || (ctx.env.refType === 'tag' ? ctx.env.refName : ''),
  destination(ctx) {
    const tag = this.tag(ctx);
    return `${ctx.env.repository || 'this repository'} release ${tag || '(no tag)'}`;
  },
  credential: (ctx) => (ctx.inputs.githubToken ? { kind: 'token', from: 'github-token' } : { kind: 'none' }),
  async prepare(ctx) {
    const tag = this.tag(ctx);
    if (!tag) throw new Error('github-release needs a tag: run the workflow on a tag push, or set release-tag');
    const repo = ctx.env.repository;
    if (!repo) throw new Error('GITHUB_REPOSITORY is not set');
    const empty = { repo, tag, rel: null, created: false, assets: new Map(), names: new Map(), sums: [] };
    if (!ctx.inputs.githubToken) {
      if (ctx.dryRun) return empty;
      throw noToken();
    }
    const gh = client(ctx);
    let rel;
    try {
      rel = await find(gh, repo, tag);
    } catch (e) {
      if (!ctx.dryRun) throw e;
      console.log(`::warning::could not read release ${tag}: ${e.message}`);
      return { ...empty, gh };
    }
    let created = false;
    if (!rel && !ctx.dryRun) {
      try {
        await gh.call('GET', `/repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`);
      } catch (e) {
        if (e.status === 404) throw new Error(`tag ${tag} does not exist in ${repo}: push the tag first`);
        throw e;
      }
      rel = await gh.call('POST', `/repos/${repo}/releases`, { tag_name: tag, name: tag, draft: true, prerelease: isPrerelease(tag), generate_release_notes: true });
      created = true;
      console.log(`Created draft release ${tag}`);
    }
    const assets = rel ? await listAssets(gh, repo, rel.id) : [];
    if (rel && rel.immutable && !rel.draft) console.log(`::warning::release ${tag} is immutable: new assets cannot be added to it`);
    return { gh, repo, tag, rel, created, assets: new Map(assets.map((a) => [a.name, a])), names: new Map(), sums: [] };
  },
  async publish(item, st, ctx) {
    const name = item.name;
    const clash = st.names.get(name);
    if (clash) {
      if (clash.sha256 === item.sha256) return { status: 'exists', detail: `same file as ${clash.rel}` };
      // one project built on several runners writes its SBOMs under the same names on each
      const sbom = /\.(spdx|cdx)\.json$/i.test(name) ? ' (an SBOM: turn sbom on in one of the jobs that build this project)' : '';
      return { status: 'failed', detail: `two different files are named ${name} (${clash.rel} and ${item.rel}); a release asset name must be unique${sbom}` };
    }
    st.names.set(name, item);
    const have = st.assets.get(name);
    if (have) {
      const digest = digestOf(have);
      if (digest && digest !== item.sha256) return { status: 'failed', detail: `the release already has a different ${name} (sha256 ${digest})` };
      if (!ctx.skipExisting && !digest) return { status: 'failed', detail: `the release already has ${name}` };
      st.sums.push({ name, sha256: item.sha256 });
      return { status: 'exists', url: have.browser_download_url };
    }
    if (ctx.dryRun) {
      st.sums.push({ name, sha256: item.sha256 });
      return { status: 'dry-run' };
    }
    try {
      const a = await st.gh.upload(st.rel.upload_url, item.abs, name);
      st.sums.push({ name, sha256: item.sha256 });
      console.log(`  ✔ uploaded ${name}`);
      return { status: 'published', url: a && a.browser_download_url };
    } catch (e) {
      return { status: 'failed', detail: e.message };
    }
  },
  /** SHA256SUMS for the release, then publish the draft this run created. */
  async finish(st, ctx, results) {
    if (!st || !st.rel) return { url: '' };
    const bad = results.some((r) => r.status === 'failed' || r.status === 'not-run');
    if (bad) {
      if (st.created) console.log(`::warning::release ${st.tag} stays a draft because an upload failed; re-run the job to finish it`);
      return { url: st.rel.html_url };
    }
    const extra = [];
    if (st.sums.length && !ctx.dryRun) {
      const text = st.sums.sort((a, b) => a.name.localeCompare(b.name)).map((s) => `${s.sha256}  ${s.name}`).join('\n') + '\n';
      const file = path.join(ctx.tmp, 'SHA256SUMS');
      fs.writeFileSync(file, text);
      const sha = require('crypto').createHash('sha256').update(text).digest('hex');
      const have = st.assets.get('SHA256SUMS');
      if (!have || digestOf(have) !== sha) {
        if (have) await st.gh.call('DELETE', `/repos/${st.repo}/releases/assets/${have.id}`);
        const a = await st.gh.upload(st.rel.upload_url, file, 'SHA256SUMS');
        extra.push({ target: 'github-release', file: 'SHA256SUMS', status: 'published', url: a && a.browser_download_url });
      }
    }
    let url = st.rel.html_url;
    if (st.created && !ctx.dryRun) {
      const body = { draft: false, ...(isPrerelease(st.tag) ? {} : { make_latest: 'legacy' }) };
      const rel = await st.gh.call('PATCH', `/repos/${st.repo}/releases/${st.rel.id}`, body);
      url = rel.html_url;
      console.log(`Published release ${st.tag}: ${url}`);
    }
    return { url, extra };
  },
};

function noToken() {
  return new Error('github-release needs a token: keep the default github-token and give the job `permissions: contents: write`');
}

async function find(gh, repo, tag) {
  try {
    return await gh.call('GET', `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  // Drafts have no tag yet, so the lookup above cannot see them.
  for (let page = 1; page <= 10; page++) {
    const list = await gh.call('GET', `/repos/${repo}/releases?per_page=100&page=${page}`);
    const hit = (list || []).find((r) => r.tag_name === tag);
    if (hit) return hit;
    if (!list || list.length < 100) break;
  }
  return null;
}

async function listAssets(gh, repo, id) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const list = await gh.call('GET', `/repos/${repo}/releases/${id}/assets?per_page=100&page=${page}`);
    out.push(...(list || []));
    if (!list || list.length < 100) break;
  }
  return out;
}

module.exports = { release, client, HttpError };
