'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { expandBraces, globToRegExp, matchFiles } = require('../src/util/glob');
const toml = require('../src/util/toml');
const v = require('../src/util/versions');

test('glob: brace expansion', () => {
  assert.deepEqual(expandBraces('a.{jar,war}'), ['a.jar', 'a.war']);
  assert.deepEqual(expandBraces('{x,y}/{1,2}'), ['x/1', 'x/2', 'y/1', 'y/2']);
  assert.deepEqual(expandBraces('literal{x}'), ['literal{x}']);
});

test('glob: regexp semantics', () => {
  const re = globToRegExp('**/target/*.{jar,war}');
  assert.ok(re.test('target/app.jar'));
  assert.ok(re.test('mod/a/target/app.war'));
  assert.ok(!re.test('target/classes/app.jar'));
  assert.ok(globToRegExp('test/fixtures/**').test('test/fixtures/'));
  assert.ok(!globToRegExp('*.gem').test('dir/x.gem'));
});

test('glob: matchFiles with negation, ../ and skip dirs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upb-glob-'));
  const touch = (f) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), 'x');
  };
  ['p/target/a.jar', 'p/target/original-a.jar', 'p/m/target/b.jar', 'p/node_modules/x/target/c.jar', 'out/target/d.jar', 'z.deb'].forEach(touch);
  const rel = (fs_) => fs_.map((f) => path.relative(root, f).split(path.sep).join('/'));
  assert.deepEqual(rel(matchFiles(path.join(root, 'p'), ['**/target/*.jar', '!**/target/original-*.jar'])), ['p/m/target/b.jar', 'p/target/a.jar']);
  assert.deepEqual(rel(matchFiles(path.join(root, 'p'), ['../*.deb'])), ['z.deb']);
  assert.deepEqual(rel(matchFiles(root, ['**/*.jar'], { skipAbs: [path.join(root, 'out')] })).includes('out/target/d.jar'), false);
});

test('toml: pyproject / Cargo subset', () => {
  const doc = toml.parse(`
# comment
[project]
name = "demo" # trailing
version = '1.2.3'
requires-python = ">=3.9,<3.13"
dependencies = [
  "requests>=2",  # inline comment
  "rich",
]
[tool.poetry]
packages = [{ include = "demo", from = "src" }]
[tool."uv".workspace]
members = ["packages/*"]
[[bin]]
name = "a"
[[bin]]
name = "b"
[package.metadata]
desc = """
multi
line"""
n = 1_000
`);
  assert.equal(doc.project.name, 'demo');
  assert.equal(doc.project.version, '1.2.3');
  assert.deepEqual(doc.project.dependencies, ['requests>=2', 'rich']);
  assert.deepEqual(doc.tool.poetry.packages, [{ include: 'demo', from: 'src' }]);
  assert.deepEqual(doc.tool.uv.workspace.members, ['packages/*']);
  assert.deepEqual(doc.bin.map((b) => b.name), ['a', 'b']);
  assert.equal(doc.package.metadata.desc, 'multi\nline');
  assert.equal(doc.package.metadata.n, 1000);
});

test('versions: python constraints', () => {
  assert.equal(v.pythonFromSpec('>=3.9'), null);
  assert.equal(v.pythonFromSpec('>=3.9,<3.13'), '3.12');
  assert.equal(v.pythonFromSpec('==3.11.*'), '3.11');
  assert.equal(v.pythonFromSpec('~=3.10.2'), '3.10');
  assert.equal(v.pythonFromSpec('^3.10'), null);
  assert.equal(v.pythonFromSpec('~3.11'), '3.11');
  assert.equal(v.pythonFromSpec('<=3.11'), '3.11');
  assert.equal(v.pythonFromSpec('>=3.8, <4'), null);
});

test('versions: java, node, ordering', () => {
  assert.equal(v.javaMajor('1.8'), '8');
  assert.equal(v.javaMajor('17.0.2'), '17');
  assert.equal(v.nodeFromEngines('>=18'), null);
  assert.equal(v.nodeFromEngines('^20.11.0'), '20');
  assert.equal(v.nodeFromEngines('20.x'), '20');
  assert.equal(v.pickMax(['17', '21', '8']), '21');
  assert.equal(v.pickMax(['lts/*', '20']), '20');
  assert.equal(v.pickMax(['1.22', '1.23.4', '1.9']), '1.23.4');
});

test('action.yml: metadata holds expressions only in output values', () => {
  // The runner evaluates ${{ }} anywhere in inputs/outputs, descriptions
  // included, and only a few contexts exist there: a `matrix.x` in a
  // description makes the whole action fail to load.
  const text = fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8');
  const meta = text.slice(0, text.indexOf('\nruns:'));
  const bad = meta.split(/\r?\n/)
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => line.includes('${{') && !/^\s+value: \$\{\{ steps\.[\w-]+\.outputs\.[\w-]+ \}\}$/.test(line));
  assert.deepEqual(bad, []);
});

test('action.yml: passes the Marketplace listing checks', () => {
  // The release form refuses to publish with a description of 125 characters or more.
  // Windows checkouts have CRLF line ends: compare on LF.
  const text = fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8').replace(/\r\n/g, '\n');
  const field = (key) => (new RegExp(`^${key}:\\s*(['"])(.*)\\1\\s*$`, 'm').exec(text) || [])[2];
  assert.ok(field('name'), 'name');
  const description = field('description');
  assert.ok(description && description.length < 125, `description is ${description && description.length} characters`);
  assert.match(text, /^branding:\n\s+icon: '[a-z0-9-]+'\n\s+color: '(white|black|yellow|blue|green|orange|red|purple|gray-dark)'$/m);
});
