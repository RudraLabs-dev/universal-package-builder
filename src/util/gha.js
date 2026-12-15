'use strict';
// Minimal GitHub Actions toolkit (no @actions/core dependency, so the action
// needs no bundling and runs straight from a checkout).
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const isActions = () => process.env.GITHUB_ACTIONS === 'true';

function escapeData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function input(name, def = '') {
  const key = `INPUT_${name.replace(/[ -]/g, '_').toUpperCase()}`;
  const v = process.env[key];
  return v === undefined || v.trim() === '' ? def : v.trim();
}

function boolInput(name, def = false) {
  const v = input(name, '');
  if (v === '') return def;
  return /^(true|yes|1|on)$/i.test(v);
}

function listInput(name) {
  return input(name, '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function setOutput(name, value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const delim = `upb_${crypto.randomUUID()}`;
  fs.appendFileSync(file, `${name}<<${delim}${os.EOL}${s}${os.EOL}${delim}${os.EOL}`);
}

function summary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) fs.appendFileSync(file, markdown + os.EOL);
}

const log = {
  info: (m) => console.log(m),
  debug: (m) => (isActions() ? console.log(`::debug::${escapeData(m)}`) : process.env.UPB_DEBUG && console.log(`[debug] ${m}`)),
  notice: (m) => console.log(isActions() ? `::notice::${escapeData(m)}` : `[notice] ${m}`),
  warn: (m) => console.log(isActions() ? `::warning::${escapeData(m)}` : `[warning] ${m}`),
  error: (m) => console.log(isActions() ? `::error::${escapeData(m)}` : `[error] ${m}`),
};

async function group(title, fn) {
  console.log(isActions() ? `::group::${title}` : `\n=== ${title} ===`);
  try {
    return await fn();
  } finally {
    if (isActions()) console.log('::endgroup::');
  }
}

module.exports = { input, boolInput, listInput, setOutput, summary, log, group, isActions };
