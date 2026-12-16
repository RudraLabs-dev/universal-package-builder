#!/usr/bin/env node
'use strict';
// Publishes docs/wiki/ to the repository's GitHub wiki (<repo>.wiki.git).
//
// The pages are written for the repository view, where a link to a sibling page reads
// `[Text](Page.md#anchor)`. The wiki addresses pages without the extension, so those
// links become `[Text](Page#anchor)` on the way. Everything else is copied unchanged.
//
//   WIKI_URL   git URL of the wiki repository (required)
//   WIKI_SRC   folder with the pages (default: docs/wiki next to this script)
//   WIKI_DRY   1: prepare the commit but do not push
//
// Exit codes: 0 published or nothing to change, 1 error.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.resolve(process.env.WIKI_SRC || path.join(__dirname, '..', 'docs', 'wiki'));

/** Rewrite links to sibling pages (`Page.md`, `Page.md#x`) to wiki page names. */
function toWikiLinks(text, pages) {
  return text.replace(/\]\(([A-Za-z0-9_-]+)\.md(#[^)\s]*)?\)/g, (m, page, anchor = '') => (pages.has(page) ? `](${page}${anchor})` : m));
}

function git(args, opts = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', cwd: opts.cwd });
  if (r.status !== 0 && !opts.allowFail) throw new Error(`git ${args[0]} failed${r.stderr ? `: ${r.stderr.trim()}` : ''}`);
  return r;
}

function main() {
  const url = process.env.WIKI_URL;
  if (!url) throw new Error('WIKI_URL is not set');
  const pages = fs.readdirSync(SRC).filter((f) => f.endsWith('.md'));
  if (!pages.includes('Home.md')) throw new Error(`${SRC} has no Home.md`);
  const names = new Set(pages.map((f) => f.slice(0, -3)));

  const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'wiki-'));
  const clone = git(['clone', '--quiet', '--depth', '1', url, work], { capture: true, allowFail: true });
  if (clone.status !== 0) {
    console.log(
      '::error::Could not clone the wiki repository. Enable Wikis in Settings > General > Features, open the ' +
        "repository's Wiki tab, create the first page (any text) and save it, then run this workflow again."
    );
    console.log(clone.stderr.trim());
    process.exitCode = 1;
    return;
  }

  // The wiki is generated: replace its whole content with the pages.
  for (const e of fs.readdirSync(work)) if (e !== '.git') fs.rmSync(path.join(work, e), { recursive: true, force: true });
  for (const f of pages) fs.writeFileSync(path.join(work, f), toWikiLinks(fs.readFileSync(path.join(SRC, f), 'utf8'), names));

  git(['add', '--all'], { cwd: work });
  if (git(['diff', '--cached', '--quiet'], { cwd: work, allowFail: true }).status === 0) {
    console.log('The wiki is up to date.');
    return;
  }
  const sha = (process.env.GITHUB_SHA || '').slice(0, 7);
  git(
    ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit', '--quiet', '-m', `Update the wiki from docs/wiki${sha ? ` at ${sha}` : ''}`],
    { cwd: work }
  );
  git(['--no-pager', 'show', '--stat', '--format=%s', 'HEAD'], { cwd: work });
  if (process.env.WIKI_DRY === '1') {
    console.log(`Dry run: not pushed. The prepared wiki is in ${work}`);
    return;
  }
  git(['push', '--quiet', 'origin', 'HEAD'], { cwd: work });
  console.log(`Published ${pages.length} pages.`);
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.log(`::error::${e.message}`);
    process.exitCode = 1;
  }
}

module.exports = { toWikiLinks };
