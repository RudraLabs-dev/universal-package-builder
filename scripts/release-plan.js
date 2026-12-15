#!/usr/bin/env node
'use strict';
// Decides what pushing a release tag does, before the Release workflow
// spends any CI time on it:
//   - the tag must be vMAJOR.MINOR.PATCH, optionally with -prerelease;
//   - the newest major is released from the default branch, an older one
//     only from its maintenance branch releases/vMAJOR;
//   - the floating major tag (v1, v2, ...) moves only to the highest stable
//     release of that major, so a late patch to an old minor cannot pull it
//     backwards;
//   - "Latest" on the releases page goes only to the highest stable release
//     overall, so a v1 backport published after v2 does not take it.
//
// Usage: node scripts/release-plan.js <tag>   (in a clone with every tag and
// remote branch fetched; writes step outputs when GITHUB_OUTPUT is set).

const fs = require('fs');
const { execFileSync } = require('child_process');

const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parse(tag) {
  const m = TAG.exec(tag);
  return m ? { tag, major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || null } : null;
}

// Orders by MAJOR.MINOR.PATCH only; plan() compares prereleases with stable tags alone.
function compare(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function plan(tag, { tags = [], branches = [], defaultBranch = 'main' } = {}) {
  const v = parse(tag);
  if (!v) {
    throw new Error(`'${tag}' is not a release tag: use vMAJOR.MINOR.PATCH, optionally with a -prerelease suffix (v1.2.0, v2.0.0-rc.1).`);
  }
  const stable = tags.map(parse).filter((t) => t && !t.pre && t.tag !== tag);
  const newestMajor = Math.max(0, ...stable.map((t) => t.major));
  const line = `releases/v${v.major}`;

  if (!branches.includes(line) && !(branches.includes(defaultBranch) && v.major >= newestMajor)) {
    const where = v.major >= newestMajor ? `${defaultBranch} or ${line}` : line;
    throw new Error(`${tag} points at a commit that is not on ${where}. ` +
      `v${newestMajor} is the newest major, so ${defaultBranch} carries it; older majors are released from releases/vMAJOR.`);
  }

  const sameMajor = stable.filter((t) => t.major === v.major);
  const previous = sameMajor.filter((t) => compare(t, v) < 0).sort(compare).pop();
  return {
    version: tag.slice(1),
    major: `v${v.major}`,
    prerelease: Boolean(v.pre),
    moveMajor: !v.pre && sameMajor.every((t) => compare(t, v) < 0),
    latest: !v.pre && stable.every((t) => compare(t, v) < 0),
    notesStartTag: previous ? previous.tag : '',
  };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function lines(text) {
  return text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function main() {
  const tag = process.argv[2] || (process.env.GITHUB_REF || '').replace(/^refs\/tags\//, '');
  if (!tag) throw new Error('No tag given: pass it as the first argument.');
  const sha = git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`);
  const tags = lines(git('tag', '--list', 'v*'));
  const branches = lines(git('branch', '--remotes', '--contains', sha, '--format=%(refname:short)'))
    .map((b) => b.replace(/^origin\//, ''));
  const result = { tag, sha, ...plan(tag, { tags, branches, defaultBranch: process.env.DEFAULT_BRANCH || 'main' }) };

  const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT,
      Object.entries(result).map(([k, val]) => `${kebab(k)}=${val}\n`).join(''));
  }
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { parse, compare, plan };
