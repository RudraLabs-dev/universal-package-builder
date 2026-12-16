'use strict';
// Trusted publishing: trade the job's GitHub OIDC ID token for a short-lived
// registry token. The exchanges follow the registries' own actions:
//   PyPI      pypa/gh-action-pypi-publish (oidc-exchange.py)
//   RubyGems  rubygems/configure-rubygems-credentials (src/oidc/trustedPublisher.ts)
//   NuGet     NuGet/login (src/index.ts)
// npm needs none of this: npm 11.5.1+ does the exchange itself.
const { addSecret } = require('./run');

const TIMEOUT = 60 * 1000;

class OidcError extends Error {}

/** True when the job may request an ID token (`permissions: id-token: write`). */
const available = () => !!(process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);

async function readJson(res) {
  const text = await res.text();
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: null, text };
  }
}

/** The job's OIDC ID token for `audience`. */
async function githubIdToken(audience) {
  if (!available()) {
    throw new OidcError('the job cannot request an OIDC token: add `permissions: id-token: write` to the publishing job');
  }
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience', audience);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const { json } = await readJson(res);
  if (!res.ok || !json || typeof json.value !== 'string') throw new OidcError(`GitHub did not issue an OIDC token for audience '${audience}' (HTTP ${res.status})`);
  addSecret(json.value);
  return json.value;
}

/** PyPI (and TestPyPI, or any index with the same API): an upload token for `uploadUrl`. */
async function pypiToken(uploadUrl) {
  const u = new URL(uploadUrl);
  const base = `${u.protocol}//${u.host}`;
  const aud = await fetch(`${base}/_/oidc/audience`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) });
  const { json: audJson } = await readJson(aud);
  if (!aud.ok || !audJson || !audJson.audience) throw new OidcError(`${u.host} does not support trusted publishing (no OIDC audience, HTTP ${aud.status})`);
  const idToken = await githubIdToken(audJson.audience);
  const res = await fetch(`${base}/_/oidc/mint-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: idToken }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const { json, text } = await readJson(res);
  if (!res.ok || !json || typeof json.token !== 'string') {
    const why = json && Array.isArray(json.errors) ? json.errors.map((e) => `${e.code}: ${e.description}`).join('; ') : text.slice(0, 300);
    throw new OidcError(`${u.host} refused the trusted publishing exchange (HTTP ${res.status}): ${why || 'no detail'}. Check the trusted publisher on the project's publishing settings: owner, repository, workflow file name and environment must match this job`);
  }
  addSecret(json.token);
  return json.token;
}

/** RubyGems: an API key for `host` (default audience: the host name, rubygems.org). */
async function rubygemsToken(host) {
  const u = new URL(host);
  const idToken = await githubIdToken(u.hostname);
  const res = await fetch(new URL('/api/v1/oidc/trusted_publisher/exchange_token', u), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jwt: idToken }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const { json, text } = await readJson(res);
  if (!res.ok || !json || typeof json.rubygems_api_key !== 'string') {
    throw new OidcError(`${u.host} refused the trusted publishing exchange (HTTP ${res.status}): ${(text || '').slice(0, 300) || 'no detail'}. Add a trusted publisher for this repository and workflow on ${u.host}`);
  }
  addSecret(json.rubygems_api_key);
  return json.rubygems_api_key;
}

/** NuGet.org: a short-lived API key for `user` (the account that created the trusted publishing policy). */
async function nugetToken({ user, tokenUrl = 'https://www.nuget.org/api/v2/token', audience = 'https://www.nuget.org' }) {
  const idToken = await githubIdToken(audience);
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`, 'User-Agent': 'universal-package-builder' },
    body: JSON.stringify({ username: user, tokenType: 'ApiKey' }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const { json, text } = await readJson(res);
  if (!res.ok || !json || typeof json.apiKey !== 'string') {
    const why = json && typeof json.error === 'string' ? json.error : (text || '').slice(0, 300);
    throw new OidcError(`NuGet refused the trusted publishing exchange (HTTP ${res.status}): ${why || 'no detail'}. nuget-user must be the user who created the trusted publishing policy`);
  }
  addSecret(json.apiKey);
  return json.apiKey;
}

module.exports = { available, githubIdToken, pypiToken, rubygemsToken, nugetToken, OidcError };
