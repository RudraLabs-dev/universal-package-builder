#!/usr/bin/env node
'use strict';
// Stand-in for npm, python (twine, pip, venv), dotnet, gem, docker and helm in
// the publish tests. It behaves by the name it is called under, appends what it
// was asked to do (argv, credential env, stdin) to $FAKE_LOG as JSON lines,
// and reads FAKE_* variables to simulate registry answers.
const fs = require('fs');
const path = require('path');

const SECRET_ENV = [
  'GITHUB_TOKEN', 'GH_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'PYPI_TOKEN', 'PYPI_API_TOKEN', 'TWINE_PASSWORD',
  'NUGET_API_KEY', 'GEM_HOST_API_KEY', 'RUBYGEMS_API_KEY', 'REGISTRY_USERNAME', 'REGISTRY_PASSWORD',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_RUNTIME_TOKEN', 'UPB_NPM_TOKEN',
];
const self = process.argv[1];
const name = path.basename(self).replace(/\.(cmd|js)$/, '');
const args = process.argv.slice(2);
const env = process.env;

function log(extra = {}) {
  const rec = {
    tool: name === 'npm-cli' ? 'npm' : name,
    viaInstalled: name === 'npm-cli',
    args,
    cwd: process.cwd(),
    secretEnv: SECRET_ENV.filter((k) => env[k] !== undefined && env[k] !== ''),
    values: Object.fromEntries(['UPB_NPM_TOKEN', 'TWINE_USERNAME', 'TWINE_PASSWORD', 'GEM_HOST_API_KEY', 'DOCKER_CONFIG', 'HELM_REGISTRY_CONFIG', 'REGISTRY_AUTH_FILE'].filter((k) => env[k]).map((k) => [k, env[k]])),
    ...extra,
  };
  if (env.NPM_CONFIG_USERCONFIG && fs.existsSync(env.NPM_CONFIG_USERCONFIG)) rec.npmrc = fs.readFileSync(env.NPM_CONFIG_USERCONFIG, 'utf8');
  fs.appendFileSync(env.FAKE_LOG, JSON.stringify(rec) + '\n');
}
const out = (s) => process.stdout.write(s + '\n');
const fail = (s, code = 1) => {
  process.stderr.write(s + '\n');
  process.exit(code);
};
const readStdin = () => {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
};
const copySelf = (dest) => {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(self, dest);
  fs.chmodSync(dest, 0o755);
};

if (name === 'npm' || name === 'npm-cli') {
  if (args[0] === '--version') out(name === 'npm-cli' ? '11.21.3' : env.FAKE_NPM_VERSION || '11.21.3');
  else if (args[0] === 'view') {
    log();
    const published = JSON.parse(env.FAKE_NPM_PUBLISHED || '{}')[args[1]];
    if (!published) fail('{"error":{"code":"E404","summary":"Not Found"}}');
    out(JSON.stringify(published));
  } else if (args[0] === 'install') {
    log();
    const prefix = args[args.indexOf('--prefix') + 1];
    copySelf(path.join(prefix, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  } else if (args[0] === 'publish' || (args[0] === 'stage' && args[1] === 'publish')) {
    log();
    if (env.FAKE_NPM_FAIL) fail(env.FAKE_NPM_FAIL);
    out('+ published');
  } else fail(`fake npm: unexpected ${args.join(' ')}`);
} else if (name === 'python3' || name === 'python') {
  const venvDir = path.dirname(path.dirname(self));
  if (args[0] === '-m' && args[1] === 'venv') {
    log();
    copySelf(path.join(args[2], 'bin', 'python'));
  } else if (args[0] === '-m' && args[1] === 'pip') {
    log();
    fs.writeFileSync(path.join(venvDir, 'twine-installed'), '');
  } else if (args[0] === '-m' && args[1] === 'twine') {
    if (args[2] === '--version') {
      if (!fs.existsSync(path.join(venvDir, 'twine-installed'))) fail('No module named twine');
      out('twine version 7.0.0 (keyring: 25.6.0, packaging: 26.1)');
    } else if (args[2] === 'check') {
      log();
      if (env.FAKE_TWINE_CHECK_FAIL) fail('Checking dist: FAILED\nERROR    `long_description` has syntax errors in markup');
      out(`Checking ${args[3]}: PASSED`);
    } else if (args[2] === 'upload') {
      log();
      const url = args[args.indexOf('--repository-url') + 1];
      const file = path.basename(args[args.length - 1]);
      const pypiOrg = /^https:\/\/(upload\.|test\.)?pypi\.org\//.test(url);
      // twine 7 takes --skip-existing for PyPI and TestPyPI only
      if (args.includes('--skip-existing') && !pypiOrg) fail(`UnsupportedConfiguration: The configured repository ${url} does not support skipping existing packages.`);
      if (env.FAKE_TWINE_SKIP && args.includes('--skip-existing')) out(`Skipping ${file} because it appears to already exist`);
      else if (env.FAKE_TWINE_DUP) {
        // what pypiserver answers to a second upload, as twine prints it with --verbose
        if (args.includes('--verbose')) out(`INFO     Response from ${url}:\n         400 Bad Request\nINFO     Package '${file}' already exists!`);
        fail(`ERROR    HTTPError: 400 Bad Request from ${url}\n         Bad Request`);
      } else out(`View at:\n${pypiOrg ? 'https://pypi.org/project/demo/' : url}`);
    } else fail(`fake twine: unexpected ${args.join(' ')}`);
  } else fail(`fake python: unexpected ${args.join(' ')}`);
} else if (name === 'dotnet') {
  log();
  // A folder feed: like `nuget push` into an empty or flat folder, copy the package in, overwriting.
  const source = args[args.indexOf('--source') + 1];
  if (!/^https?:/.test(source)) {
    fs.mkdirSync(source, { recursive: true });
    fs.copyFileSync(args[2], path.join(source, path.basename(args[2])));
  }
  if (env.FAKE_NUGET_CONFLICT) out("warn : Conflict (409): The feed already contains 'Demo.Lib 2.0.0'.");
  else out('info : Your package was pushed.');
} else if (name === 'gem') {
  log();
  if (env.FAKE_GEM_REPUSH) fail('Repushing of gem versions is not allowed.\nPlease use `gem yank` to remove bad gem releases.');
  out('Successfully registered gem: demo-gem (0.1.0)');
} else if (name === 'docker' || name === 'helm') {
  const login = args.includes('login');
  log(login ? { stdin: readStdin() } : {});
  if (args[0] === 'load') out(`Loaded image: ${env.FAKE_LOADED || 'demo:1.2.0'}`);
  if (args[0] === 'push' && env.FAKE_PUSH_FAIL) fail('denied: permission_denied: write_package');
  if (name === 'helm' && args[0] === 'push') out(`Pushed: ${args[2].replace('oci://', '')}/mychart:0.3.0\nDigest: sha256:abc`);
  if (name === 'helm' && args[0] === 'show') {
    if (!env.FAKE_HELM_EXISTS) fail(`Error: failed to perform "FetchReference" on source: ${args[2].replace('oci://', '')}:${args[4]}: not found`);
    out(`apiVersion: v2\nname: ${args[2].split('/').pop()}\nversion: ${args[4]}`);
  }
} else fail(`fake-cli: unknown tool ${name}`);
