'use strict';
// Probe the runner: OS/arch, hosting, git context and which tools are on PATH.
// Pure filesystem lookups (no process spawning) so it is fast on every runner.
const fs = require('fs');
const path = require('path');

const TOOLS = [
  'node', 'npm', 'pnpm', 'yarn', 'bun', 'corepack',
  'python', 'python3', 'pip', 'uv', 'poetry',
  'java', 'mvn', 'gradle', 'sbt',
  'go', 'goreleaser', 'nfpm',
  'cargo', 'rustup',
  'dotnet',
  'ruby', 'gem', 'bundle',
  'php', 'composer',
  'dart', 'flutter',
  'mix', 'elixir',
  'swift',
  'cmake', 'cpack', 'make', 'autoreconf',
  'docker', 'podman', 'helm',
  'dpkg-buildpackage', 'rpmbuild',
  'tar', 'sudo',
];

function which(cmd, envPath = process.env.PATH || process.env.Path || '') {
  const isWin = process.platform === 'win32';
  // On Windows an extension-less match (e.g. npm's bash shim) is not runnable from cmd.exe: only use PATHEXT.
  const exts = isWin && !path.extname(cmd) ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  if (cmd.includes('/') || cmd.includes('\\')) {
    for (const e of exts) if (isExecutable(cmd + e)) return path.resolve(cmd + e);
    return null;
  }
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const e of exts) {
      const p = path.join(dir, cmd + e);
      if (isExecutable(p)) return p;
    }
  }
  return null;
}

function isExecutable(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    return (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function probe() {
  const os = { linux: 'linux', darwin: 'macos', win32: 'windows' }[process.platform] || process.platform;
  const tools = {};
  for (const t of TOOLS) tools[t] = which(t);
  const ref = process.env.GITHUB_REF || '';
  const refType = process.env.GITHUB_REF_TYPE || (ref.startsWith('refs/tags/') ? 'tag' : ref ? 'branch' : '');
  const refName = process.env.GITHUB_REF_NAME || ref.replace(/^refs\/(heads|tags)\//, '');
  const tagVersion = refType === 'tag' ? refName.replace(/^v(?=\d)/, '') : '';
  return {
    os,
    arch: process.arch,
    hosting: process.env.GITHUB_ACTIONS === 'true' ? process.env.RUNNER_ENVIRONMENT || 'github-hosted' : process.env.CI ? 'ci' : 'local',
    runnerName: process.env.RUNNER_NAME || '',
    event: process.env.GITHUB_EVENT_NAME || '',
    ref,
    refType,
    refName,
    sha: process.env.GITHUB_SHA || '',
    repository: process.env.GITHUB_REPOSITORY || '',
    serverUrl: process.env.GITHUB_SERVER_URL || 'https://github.com',
    workspace: path.resolve(process.env.GITHUB_WORKSPACE || process.cwd()),
    tagVersion,
    isRoot: typeof process.getuid === 'function' && process.getuid() === 0,
    tools,
    has: (t) => !!(tools[t] ?? which(t)),
    which,
  };
}

module.exports = { probe, which };
