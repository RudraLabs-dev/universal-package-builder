#!/usr/bin/env node
'use strict';
// A small gem host for the publish e2e job in CI. It answers what a RubyGems
// server answers to `gem push` and to the version list the publisher reads first:
//
//   POST /api/v1/gems                  the API key in Authorization; 409 for a version it has
//   GET  /api/v1/versions/<name>.json  [{ number, platform }], 404 for an unknown gem
//   GET  /gems/<name>-<version>.gem    the bytes that were pushed, to compare with the file
//
// Usage: node test/helpers/gem-server.js <port> <api-key> <dir>
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { tarRead } = require('../../src/util/archive');

const [port, key, dir] = process.argv.slice(2);
if (!port || !key || !dir) {
  console.error('usage: gem-server.js <port> <api-key> <dir>');
  process.exit(2);
}
fs.mkdirSync(dir, { recursive: true });
const versions = new Map(); // name -> [{ number, platform }]

function spec(file) {
  const meta = tarRead(file, ['metadata.gz'])['metadata.gz'];
  if (!meta) throw new Error('not a gem: no metadata.gz');
  const yaml = zlib.gunzipSync(meta).toString('utf8');
  const top = (k) => ((yaml.match(new RegExp(`^${k}:\\s*(\\S+)\\s*$`, 'm')) || [])[1] || '').replace(/^["']|["']$/g, '');
  const number = (yaml.match(/^version:\s*!ruby\/object:Gem::Version\s*\n\s+version:\s*(\S+)/m) || [])[1];
  return { name: top('name'), number: (number || '').replace(/^["']|["']$/g, ''), platform: top('platform') || 'ruby' };
}

function send(res, code, body, type = 'text/plain') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}

http
  .createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      console.log(`${req.method} ${url.pathname}`);
      if (req.method === 'POST' && url.pathname === '/api/v1/gems') {
        if (req.headers.authorization !== key) return send(res, 401, 'Access Denied. Please sign up for an account at http://localhost');
        const tmp = path.join(dir, `upload-${process.pid}-${Date.now()}.gem`);
        fs.writeFileSync(tmp, Buffer.concat(chunks));
        let s;
        try {
          s = spec(tmp);
        } catch (e) {
          fs.rmSync(tmp, { force: true });
          return send(res, 422, `RubyGems.org cannot process this gem: ${e.message}`);
        }
        const list = versions.get(s.name) || [];
        if (list.some((v) => v.number === s.number && v.platform === s.platform)) {
          fs.rmSync(tmp, { force: true });
          return send(res, 409, 'Repushing of gem versions is not allowed.\nPlease use `gem yank` to remove bad gem releases.');
        }
        const suffix = s.platform === 'ruby' ? '' : `-${s.platform}`;
        fs.renameSync(tmp, path.join(dir, `${s.name}-${s.number}${suffix}.gem`));
        versions.set(s.name, [{ number: s.number, platform: s.platform }, ...list]);
        return send(res, 200, `Successfully registered gem: ${s.name} (${s.number}${suffix})`);
      }
      const v = url.pathname.match(/^\/api\/v1\/versions\/([^/]+)\.json$/);
      if (req.method === 'GET' && v) {
        const list = versions.get(decodeURIComponent(v[1]));
        return list ? send(res, 200, JSON.stringify(list), 'application/json') : send(res, 404, 'This rubygem could not be found.');
      }
      const g = url.pathname.match(/^\/gems\/([^/]+\.gem)$/);
      if (req.method === 'GET' && g && fs.existsSync(path.join(dir, path.basename(g[1])))) {
        return send(res, 200, fs.readFileSync(path.join(dir, path.basename(g[1]))), 'application/octet-stream');
      }
      return send(res, 404, 'Not Found');
    });
  })
  .listen(Number(port), '127.0.0.1', () => console.log(`gem server on http://127.0.0.1:${port}`));
