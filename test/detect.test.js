'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { discover, toolchainPlan } = require('../src/detect');

const FIX = path.join(__dirname, 'fixtures');
// A runner with nothing installed: every needed toolchain must be set up.
const bareEnv = { os: 'linux', arch: 'x64', repository: 'acme/widgets', has: () => false };
const byId = (projects) => Object.fromEntries(projects.map((p) => [p.id, p]));

test('discovers every fixture ecosystem', () => {
  const { projects, warnings } = discover({ root: FIX, env: bareEnv, maxDepth: 3 });
  assert.deepEqual(warnings, []);
  const ids = projects.map((p) => p.id).sort();
  assert.deepEqual(ids, [
    'autotools:autotools-lib',
    'autotools:detect-only/autotools-lib',
    'cmake:cmake-cpack',
    'dart:dart-cli',
    'dart:detect-only/dart-cli',
    'dart:detect-only/flutter-app',
    'dart:flutter-web',
    'debian:debian-pkg',
    'docker:docker-app',
    'dotnet:detect-only/dotnet-sln',
    'dotnet:dotnet-lib',
    'elixir:detect-only/elixir-lib',
    'elixir:elixir-lib',
    'go:go-cli',
    'gradle:gradle-app',
    'helm:helm-chart',
    'make:make-only',
    'maven:maven-app',
    'maven:maven-multi',
    'nfpm:nfpm-pkg',
    'node:node-npm',
    'node:pnpm-monorepo',
    'php:php-lib',
    'python:detect-only/uv-workspace',
    'python:python-lib',
    'ruby:ruby-gem',
    'rust:rust-cli',
    'sbt:detect-only/sbt-app',
    'sbt:sbt-app',
    'swift:detect-only/swift-cli',
    'swift:swift-cli',
  ]);
});

test('workspace / multi-module roots claim their members', () => {
  const { projects } = discover({ root: FIX, env: bareEnv, maxDepth: 4 });
  const ids = projects.map((p) => p.id);
  assert.ok(!ids.some((i) => i.startsWith('node:pnpm-monorepo/')), 'pnpm workspace members are built by the root');
  assert.ok(!ids.some((i) => i.startsWith('maven:maven-multi/')), 'maven modules are built by the reactor');
  assert.ok(!ids.includes('python:detect-only/uv-workspace/packages/a'), 'uv workspace members are built by the root');
  assert.ok(!ids.includes('make:detect-only/autotools-lib'), 'make is a fallback only');
  assert.ok(!ids.includes('python:detect-only/python-ruff-only'), 'tool-config-only pyproject is not a package');
});

test('project details and toolchain resolution', () => {
  const p = byId(discover({ root: FIX, env: bareEnv, maxDepth: 3 }).projects);
  assert.equal(p['node:node-npm'].toolchain.node, '20');
  assert.equal(p['node:pnpm-monorepo'].meta.pm, 'pnpm');
  assert.equal(p['maven:maven-app'].toolchain.java, '17');
  assert.equal(p['maven:maven-multi'].toolchain.java, '8');
  assert.equal(p['gradle:gradle-app'].toolchain.java, '17');
  assert.equal(p['go:go-cli'].toolchain.go, '1.22');
  assert.equal(p['python:detect-only/uv-workspace'].toolchain.python, '3.12');
  assert.equal(p['python:detect-only/uv-workspace'].meta.frontend, 'uv');
  assert.equal(p['dotnet:detect-only/dotnet-sln'].toolchain.dotnet, '8.0.404\n9.0.x');
  assert.equal(p['dotnet:detect-only/dotnet-sln'].runsOn, 'windows-latest');
  assert.equal(p['elixir:detect-only/elixir-lib'].toolchain.elixir, '1.17.3');
  assert.equal(p['dart:detect-only/flutter-app'].toolchain.flutter, '3.24.3');
  assert.equal(p['docker:docker-app'].meta.image, 'widgets-docker-app');
  assert.equal(p['nfpm:nfpm-pkg'].version, null, '${VERSION} placeholders are not versions');
  assert.equal(p['swift:detect-only/swift-cli'].runsOn, 'ubuntu-latest');
});

test('toolchain plan: pinned versions win, defaults fill gaps', () => {
  const { projects } = discover({ root: FIX, env: bareEnv, maxDepth: 3 });
  const plan = toolchainPlan(projects, bareEnv);
  assert.equal(plan['node-version'], '20');
  assert.equal(plan['java-version'], '17');
  assert.equal(plan['java-distribution'], 'temurin');
  assert.equal(plan['go-version'], '1.22');
  assert.equal(plan['rust-toolchain'], 'stable');
  assert.equal(plan['setup-helm'], 'true');
  assert.equal(plan['setup-sbt'], 'true');
  assert.equal(plan['setup-gradle'], 'true');
  assert.equal(plan['flutter-version'], '3.24.3');
  assert.equal(plan['flutter-channel'], 'stable');
  assert.equal(plan['otp-version'], '27.1');
});

test('toolchain plan: unpinned tools already on the runner are not re-installed', () => {
  const { projects } = discover({ root: path.join(FIX, 'ruby-gem'), env: bareEnv });
  assert.equal(toolchainPlan(projects, bareEnv)['ruby-version'], 'ruby');
  assert.equal(toolchainPlan(projects, { ...bareEnv, has: (t) => t === 'ruby' })['ruby-version'], '');
});

test('exclude, ecosystem filter and config overrides', () => {
  const ex = discover({ root: FIX, env: bareEnv, exclude: ['detect-only/**', 'maven-*'] }).projects.map((p) => p.id);
  assert.ok(!ex.some((i) => i.includes('detect-only') || i.startsWith('maven:')));
  const only = discover({ root: FIX, env: bareEnv, ecosystems: new Set(['rust', 'go']) }).projects.map((p) => p.id);
  assert.deepEqual(only.sort(), ['go:go-cli', 'rust:rust-cli']);
  const cfg = { projects: { 'go:go-cli': { skip: 'not today', 'runs-on': 'macos-latest', toolchain: { go: '1.23' } } } };
  const g = byId(discover({ root: FIX, env: bareEnv, config: cfg }).projects)['go:go-cli'];
  assert.equal(g.skip, 'not today');
  assert.equal(g.runsOn, 'macos-latest');
  assert.equal(g.toolchain.go, '1.23');
});

