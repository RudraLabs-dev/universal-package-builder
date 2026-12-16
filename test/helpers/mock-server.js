'use strict';
// One local HTTP server that plays the parts the publish tests need: the
// Actions OIDC token endpoint, PyPI / RubyGems / NuGet token exchanges, the
// RubyGems versions API and enough of the GitHub Releases REST API.
const http = require('http');
const crypto = require('crypto');

function start() {
  const state = {
    requests: [],
    tags: new Set(['v1.2.0', 'v2.0.0-rc.1']),
    releases: [],
    assets: [],
    gemVersions: [{ number: '0.0.9', platform: 'ruby' }],
    pypiAudience: 'pypi-test',
    nextId: 1,
  };
  let base = '';

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const releaseJson = (r) => ({
    ...r,
    upload_url: `${base}/upload/releases/${r.id}/assets{?name,label}`,
    html_url: `https://github.example/o/r/releases/tag/${r.tag_name}`,
    assets: state.assets.filter((a) => a.release === r.id),
  });

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, base);
      const p = url.pathname;
      let json = null;
      try {
        json = body.length && /json/.test(req.headers['content-type'] || '') ? JSON.parse(body.toString('utf8')) : null;
      } catch {
        /* ignore */
      }
      state.requests.push({ method: req.method, path: p, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization || '', json, size: body.length });

      // ---- Actions OIDC
      if (p === '/oidc') {
        if (req.headers.authorization !== 'Bearer request-token') return send(res, 401, { message: 'bad request token' });
        return send(res, 200, { value: `jwt-for-${url.searchParams.get('audience')}` });
      }
      // ---- PyPI
      if (p === '/_/oidc/audience') return send(res, 200, { audience: state.pypiAudience });
      if (p === '/_/oidc/mint-token') {
        if (!state.rejectPypi && json && json.token === `jwt-for-${state.pypiAudience}`) return send(res, 200, { success: true, token: 'pypi-minted-token' });
        return send(res, 422, { message: 'Token request failed', errors: [{ code: 'invalid-publisher', description: 'valid token, but no corresponding publisher' }] });
      }
      // ---- RubyGems
      if (p === '/api/v1/oidc/trusted_publisher/exchange_token') {
        if (json && json.jwt === 'jwt-for-127.0.0.1') return send(res, 201, { rubygems_api_key: 'rubygems-minted-key', name: 'GitHub Actions', scopes: ['push_rubygem'], expires_at: '2026-12-16T05:00:00Z' });
        return send(res, 404, { error: 'No trusted publisher' });
      }
      if (p.startsWith('/api/v1/versions/')) return send(res, 200, state.gemVersions);
      // ---- NuGet
      if (p === '/api/v2/token') {
        if (req.headers.authorization === 'Bearer jwt-for-https://www.nuget.org' && json && json.username === 'alice' && json.tokenType === 'ApiKey') return send(res, 200, { apiKey: 'nuget-minted-key' });
        return send(res, 401, { error: 'No matching trust policy owned by user' });
      }
      // ---- GitHub REST
      if (!/^Bearer gh-token$/.test(req.headers.authorization || '') && (p.startsWith('/repos/') || p.startsWith('/upload/'))) return send(res, 401, { message: 'Bad credentials' });
      let m;
      if ((m = p.match(/^\/repos\/o\/r\/releases\/tags\/(.+)$/))) {
        const r = state.releases.find((x) => x.tag_name === decodeURIComponent(m[1]) && !x.draft);
        return r ? send(res, 200, releaseJson(r)) : send(res, 404, { message: 'Not Found' });
      }
      if (p === '/repos/o/r/releases' && req.method === 'GET') return send(res, 200, state.releases.map(releaseJson));
      if (p === '/repos/o/r/releases' && req.method === 'POST') {
        const r = { id: state.nextId++, tag_name: json.tag_name, name: json.name, draft: !!json.draft, prerelease: !!json.prerelease, immutable: false, created: json };
        state.releases.push(r);
        return send(res, 201, releaseJson(r));
      }
      if ((m = p.match(/^\/repos\/o\/r\/git\/ref\/tags\/(.+)$/))) {
        return state.tags.has(decodeURIComponent(m[1])) ? send(res, 200, { ref: `refs/tags/${m[1]}` }) : send(res, 404, { message: 'Not Found' });
      }
      if ((m = p.match(/^\/repos\/o\/r\/releases\/(\d+)\/assets$/))) return send(res, 200, state.assets.filter((a) => a.release === Number(m[1])));
      if ((m = p.match(/^\/repos\/o\/r\/releases\/assets\/(\d+)$/)) && req.method === 'DELETE') {
        state.assets = state.assets.filter((a) => a.id !== Number(m[1]));
        return send(res, 204);
      }
      if ((m = p.match(/^\/repos\/o\/r\/releases\/(\d+)$/)) && req.method === 'PATCH') {
        const r = state.releases.find((x) => x.id === Number(m[1]));
        Object.assign(r, { draft: json.draft, patched: json });
        return send(res, 200, releaseJson(r));
      }
      if ((m = p.match(/^\/upload\/releases\/(\d+)\/assets$/))) {
        const name = url.searchParams.get('name');
        const release = Number(m[1]);
        if (state.assets.some((a) => a.release === release && a.name === name)) return send(res, 422, { message: 'Validation Failed', errors: [{ resource: 'ReleaseAsset', code: 'already_exists', field: 'name' }] });
        if (Number(req.headers['content-length']) !== body.length) return send(res, 400, { message: 'bad length' });
        const a = { id: state.nextId++, release, name, size: body.length, digest: `sha256:${crypto.createHash('sha256').update(body).digest('hex')}`, browser_download_url: `https://github.example/o/r/releases/download/x/${name}`, body: body.toString('utf8') };
        state.assets.push(a);
        return send(res, 201, a);
      }
      return send(res, 404, { message: `mock: no route for ${req.method} ${p}` });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve({ base, state, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

module.exports = { start };
