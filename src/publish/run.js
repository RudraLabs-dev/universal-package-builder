'use strict';
// Runs the registry clients (npm, twine, dotnet, gem, docker, helm).
// Each client gets an environment without the other registries' credentials,
// secrets are masked in the job log, and output is streamed with known
// secrets replaced by ***.
const path = require('path');
const { spawn } = require('child_process');
const { which } = require('../env');
const { isActions } = require('../util/gha');

/** Credentials a client never needs unless it is handed them explicitly. */
const SECRET_ENV = [
  'GITHUB_TOKEN', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
  'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'UPB_NPM_TOKEN',
  'PYPI_TOKEN', 'PYPI_API_TOKEN', 'TWINE_PASSWORD', 'TWINE_USERNAME',
  'NUGET_API_KEY', 'NUGET_AUTH_TOKEN',
  'GEM_HOST_API_KEY', 'RUBYGEMS_API_KEY',
  'REGISTRY_USERNAME', 'REGISTRY_PASSWORD',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_RUNTIME_TOKEN',
];

const secrets = new Set();

/** Mask a value in the job log (and in what this module prints). */
function addSecret(value) {
  if (typeof value !== 'string' || value.length < 4 || secrets.has(value)) return;
  secrets.add(value);
  if (isActions()) process.stdout.write(`::add-mask::${value}\n`);
}

function redact(text) {
  let s = String(text);
  for (const v of secrets) s = s.split(v).join('***');
  return s;
}

/** process.env without INPUT_* and the credentials above, plus `extra`. */
function cleanEnv(extra = {}, keep = []) {
  const e = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('INPUT_')) continue;
    if (SECRET_ENV.includes(k.toUpperCase()) && !keep.includes(k)) continue;
    e[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) e[k] = String(v);
  return e;
}

const isWin = process.platform === 'win32';
const SAFE = /^[\w\-.,/:=@+%^]+$/;
const showArg = (a) => (SAFE.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);
const quoteWin = (a) => (/^[\w\-.,/:=@+\\]+$/.test(a) ? a : `"${String(a).replace(/"/g, '\\"')}"`);

/**
 * Run `file args...`. Resolves to {ok, code, stdout, stderr, output} and
 * never rejects for a non-zero exit (the caller decides).
 * opts: env (full environment), cwd, input (written to stdin), quiet (do not
 * echo output), label (what to print instead of the command line).
 */
function run(file, args, opts = {}) {
  const env = opts.env || cleanEnv();
  const exe = /[\\/]/.test(file) ? file : which(file, env.PATH || env.Path || '') || file;
  console.log(`\x1b[36m$ ${redact(opts.label || [file, ...args].map(showArg).join(' '))}\x1b[0m`);
  return new Promise((resolve) => {
    let child;
    const stdio = [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'];
    try {
      if (isWin && /\.(cmd|bat)$/i.test(exe)) {
        child = spawn([quoteWin(exe), ...args.map(quoteWin)].join(' '), { shell: true, env, cwd: opts.cwd, stdio, windowsHide: true });
      } else {
        child = spawn(exe, args, { env, cwd: opts.cwd, stdio, windowsHide: true });
      }
    } catch (e) {
      resolve({ ok: false, code: -1, stdout: '', stderr: e.message, output: e.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    let output = '';
    const onData = (stream, sink) => (chunk) => {
      const s = chunk.toString('utf8');
      if (sink === 'out') stdout += s;
      else stderr += s;
      output += s;
      if (!opts.quiet) stream.write(redact(s));
    };
    child.stdout.on('data', onData(process.stdout, 'out'));
    child.stderr.on('data', onData(process.stderr, 'err'));
    child.on('error', (e) => {
      stderr += e.message;
      output += e.message;
    });
    child.on('close', (code, signal) => {
      resolve({ ok: code === 0, code: code === null ? -1 : code, signal, stdout, stderr, output });
    });
    if (opts.input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(opts.input);
    }
  });
}

/** Last meaningful line of a failed command, for an error message. */
function tail(r) {
  // eslint-disable-next-line no-control-regex
  const plain = redact(r.output || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = plain.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = lines.filter((l) => /error|denied|unauthori[sz]ed|forbidden|fail|refus|invalid|not found|403|401|409|400/i.test(l));
  return (err.length ? err.slice(-2) : lines.slice(-2)).join(' / ').slice(0, 400) || `exit code ${r.code}`;
}

/** Python inside a venv, per platform. */
const venvPython = (dir) => (isWin ? path.join(dir, 'Scripts', 'python.exe') : path.join(dir, 'bin', 'python'));

module.exports = { run, cleanEnv, addSecret, redact, tail, venvPython, SECRET_ENV };
