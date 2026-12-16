'use strict';
// Keeps docs/wiki honest: links and anchors resolve, every input, output and ecosystem is
// documented, and scripts/wiki-sync.js publishes the pages with wiki-style links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ECOSYSTEMS } = require('../src/ecosystems');
const { toWikiLinks } = require('../scripts/wiki-sync');

const ROOT = path.join(__dirname, '..');
const WIKI = path.join(ROOT, 'docs', 'wiki');
const REPO_URL = 'https://github.com/RudraLabs-dev/universal-package-builder';
const files = fs.readdirSync(WIKI).filter((f) => f.endsWith('.md'));
// Windows checkouts may have CRLF line endings.
const readText = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const read = (f) => readText(path.join(WIKI, f));

/** Markdown without fenced code blocks and inline code spans. */
function prose(text) {
  const out = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      out.push('');
      continue;
    }
    if (m) {
      fence = m[1];
      out.push('');
      continue;
    }
    out.push(line.replace(/``[^`]*``|`[^`]*`/g, '``'));
  }
  return out.join('\n');
}

/** The anchors GitHub generates for the headings of a page (github-slugger rules). */
function anchors(text) {
  const seen = new Map();
  const out = new Set();
  const lines = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      continue;
    }
    if (m) fence = m[1];
    else lines.push(line);
  }
  for (const line of lines) {
    const h = line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
    if (!h) continue;
    const textOnly = h[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '');
    let slug = textOnly.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-');
    const n = seen.get(slug) || 0;
    seen.set(slug, n + 1);
    if (n) slug = `${slug}-${n}`;
    out.add(slug);
  }
  return out;
}

const pageAnchors = Object.fromEntries(files.map((f) => [f, anchors(read(f))]));

test('every link between wiki pages, and to repository files, resolves', () => {
  const problems = [];
  for (const f of files) {
    for (const [, target] of prose(read(f)).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      if (target.startsWith(`${REPO_URL}/blob/main/`) || target.startsWith(`${REPO_URL}/tree/main/`)) {
        const rel = decodeURIComponent(target.replace(/^.*?\/(?:blob|tree)\/main\//, '').replace(/#.*$/, ''));
        if (!fs.existsSync(path.join(ROOT, rel))) problems.push(`${f}: ${target} (no ${rel} in the repository)`);
        continue;
      }
      if (/^(https?:|mailto:)/.test(target)) continue;
      const [page, anchor] = target.split('#');
      const file = page || f;
      if (page && !/^[A-Za-z0-9_-]+\.md$/.test(page)) {
        problems.push(`${f}: ${target} (link to a sibling page as Page.md, or use a full URL)`);
        continue;
      }
      if (!files.includes(file)) problems.push(`${f}: ${target} (no page ${file})`);
      else if (anchor !== undefined && !pageAnchors[file].has(anchor)) problems.push(`${f}: ${target} (no heading #${anchor} in ${file})`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every input and output of action.yml is documented', () => {
  const yml = readText(path.join(ROOT, 'action.yml'));
  const section = (name, next) => yml.slice(yml.indexOf(`\n${name}:\n`), yml.indexOf(`\n${next}:\n`));
  const keys = (s) => [...s.matchAll(/^ {2}([a-z0-9-]+):\s*$/gm)].map((m) => m[1]);
  const inputs = keys(section('inputs', 'outputs'));
  const outputs = keys(section('outputs', 'runs'));
  assert.ok(inputs.length > 10 && outputs.length > 5, 'action.yml was parsed');

  const doc = read('Inputs-and-Outputs.md');
  const outputsDoc = doc.slice(doc.indexOf('\n## Outputs'));
  assert.deepEqual(inputs.filter((i) => !pageAnchors['Inputs-and-Outputs.md'].has(i)), [], 'inputs without a ### section');
  assert.deepEqual(outputs.filter((o) => !outputsDoc.includes(`\`${o}\``)), [], 'outputs missing from the outputs tables');
});

test('every ecosystem has a section and a row in Ecosystems.md, and is listed in action.yml', () => {
  const doc = read('Ecosystems.md');
  const ids = ECOSYSTEMS.map((e) => e.id);
  assert.deepEqual(ids.filter((id) => !pageAnchors['Ecosystems.md'].has(id)), [], 'ecosystems without a ### section');
  assert.deepEqual(ids.filter((id) => !doc.includes(`| [\`${id}\`](#${id}) |`)), [], 'ecosystems missing from the table');
  const desc = readText(path.join(ROOT, 'action.yml')).match(/^ {2}ecosystems:\n {4}description: "(.*)"$/m)[1];
  assert.deepEqual(ids.filter((id) => !desc.split(/[^a-z0-9-]+/).includes(id)), [], "ecosystems missing from the 'ecosystems' input description");
});

test('the sidebar links every page, and Home names the current release', () => {
  const sidebar = read('_Sidebar.md');
  const pages = files.filter((f) => !f.startsWith('_'));
  assert.deepEqual(pages.filter((f) => !sidebar.includes(`](${f})`)), []);
  const { version } = JSON.parse(readText(path.join(ROOT, 'package.json')));
  assert.ok(read('Home.md').includes(`**v${version}**`), `Home.md should say it describes **v${version}**`);
});

test('wiki links: Page.md becomes Page, other links stay', () => {
  const pages = new Set(['Home', 'Getting-Started']);
  assert.equal(
    toWikiLinks('[a](Home.md) [b](Getting-Started.md#step-1) [c](Other.md) [d](https://x.test/Home.md) `x`', pages),
    '[a](Home) [b](Getting-Started#step-1) [c](Other.md) [d](https://x.test/Home.md) `x`'
  );
});

test('wiki-sync publishes the pages into a wiki repository', { skip: spawnSync('git', ['--version']).status !== 0 && 'git is not installed' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upb-wiki-test-'));
  const git = (args, cwd) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  try {
    // A wiki with one page, as GitHub creates it.
    const bare = path.join(tmp, 'wiki.git');
    git(['init', '--quiet', '--bare', bare]);
    const seed = path.join(tmp, 'seed');
    git(['clone', '--quiet', bare, seed]);
    fs.writeFileSync(path.join(seed, 'Home.md'), 'Welcome\n');
    fs.writeFileSync(path.join(seed, 'Old-Page.md'), 'gone soon\n');
    git(['add', '.'], seed);
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '--quiet', '-m', 'seed'], seed);
    git(['push', '--quiet', 'origin', 'HEAD'], seed);

    const run = () =>
      spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'wiki-sync.js')], {
        encoding: 'utf8',
        env: { ...process.env, WIKI_URL: bare, RUNNER_TEMP: tmp, GITHUB_SHA: '0123456789abcdef' },
      });
    const first = run();
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, new RegExp(`Published ${files.length} pages`));

    const check = path.join(tmp, 'check');
    git(['clone', '--quiet', bare, check]);
    const published = fs.readdirSync(check).filter((f) => f !== '.git').sort();
    assert.deepEqual(published, [...files].sort(), 'the wiki holds exactly the pages');
    const home = fs.readFileSync(path.join(check, 'Home.md'), 'utf8');
    assert.ok(home.includes('](Getting-Started)') && !/\]\([A-Za-z-]+\.md[#)]/.test(home), 'links are wiki links');
    assert.match(git(['log', '-1', '--format=%an <%ae> %s'], check), /^github-actions\[bot\] .* Update the wiki from docs\/wiki at 0123456$/m);

    const second = run();
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /The wiki is up to date/);

    const missing = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'wiki-sync.js')], {
      encoding: 'utf8',
      env: { ...process.env, WIKI_URL: path.join(tmp, 'no-such.git'), RUNNER_TEMP: tmp },
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /::error::Could not clone the wiki repository\. Enable Wikis/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
