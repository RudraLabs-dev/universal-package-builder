'use strict';
const fs = require('fs');
const path = require('path');
const fsx = require('../util/fsx');

/** File-system-safe artifact base name. */
function safeName(s) {
  return (
    String(s || '')
      .replace(/^@/, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'package'
  );
}

/** Return the wrapper command (./mvnw, gradlew.bat, ...) if the project ships one. */
function wrapper(b, posix, win) {
  const name = b.isWin ? win : posix;
  if (!fsx.isFile(path.join(b.dir, name))) return null;
  return b.isWin ? name : `./${name}`;
}

/** Git on Windows / zip downloads often drop the executable bit of wrappers. */
function chmodStep(file) {
  return {
    name: `ensure ${file} is executable`,
    fn: (b) => {
      if (b.isWin) return;
      const p = path.join(b.dir, file);
      if (fsx.isFile(p)) fs.chmodSync(p, 0o755);
    },
  };
}

/** Archive a directory into a .tar.gz (works with GNU tar and Windows' bsdtar). */
function tarDir(b, srcDir, outFile) {
  const tar = b.which('tar');
  if (!tar) throw new Error('`tar` is required to archive build output but was not found on PATH');
  const extra = b.isWin && /\\git\\/i.test(tar) ? ['--force-local'] : [];
  fsx.mkdirp(path.dirname(outFile));
  b.run([tar, ...extra, '-czf', outFile, '-C', srcDir, '.']);
}

/** Read a list of `key: value` style scalars from a simple YAML file (Chart.yaml, pubspec.yaml). */
function yamlScalar(text, key) {
  const m = String(text || '').match(new RegExp(`^${key}:\\s*["']?([^"'#\\r\\n]+?)["']?\\s*(#.*)?$`, 'm'));
  return m ? m[1].trim() : null;
}

/** Items of a top-level YAML block sequence, e.g. `packages:` in pnpm-workspace.yaml. */
function yamlList(text, key) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    if (new RegExp(`^${key}:\\s*$`).test(line)) {
      inBlock = true;
      continue;
    }
    if (!inBlock) continue;
    const m = line.match(/^\s+-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/);
    if (m) out.push(m[1].trim());
    else if (/^\S/.test(line)) break;
  }
  return out;
}

module.exports = { safeName, wrapper, chmodStep, tarDir, yamlScalar, yamlList };
