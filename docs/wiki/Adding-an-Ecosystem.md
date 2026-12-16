# Adding an ecosystem

Every build tool the action supports is one JavaScript object in `src/ecosystems/`. This page describes that
object, the helpers it gets, and the steps to add a new one with its tests and docs.

## The module

```js
'use strict';
// Zig: `zig build`, executables from zig-out/bin.
const path = require('path');

module.exports = {
  id: 'zig',                                  // used in project ids, the `ecosystems` input and output folders
  label: 'Zig',                               // shown in logs and the summary
  os: ['linux', 'macos', 'windows'],          // where it can build; other runners skip the project
  match: (names) => names.has('build.zig'),   // cheap: looks only at the file names in the folder

  detect(ctx) {                               // reads files; returns a project, or null
    const zon = ctx.read('build.zig.zon') || '';
    return {
      name: (zon.match(/\.name\s*=\s*\.?"?([\w-]+)"?/) || [])[1] || path.basename(ctx.dir),
      version: (zon.match(/\.version\s*=\s*"([^"]+)"/) || [])[1] || null,
      claims: true,                           // nested build.zig files belong to this build
      toolchain: {},
      meta: {},
    };
  },

  requires: () => [['zig']],                  // tools that must be on PATH before anything runs

  plan: (p, b) => ({                          // what to run, and what to collect
    build: [['zig', 'build', '-Doptimize=ReleaseSafe']],
    test: [['zig', 'build', 'test']],
    artifacts: ['zig-out/bin/*'],
  }),
};
```

Register it in `src/ecosystems/index.js`. The position in that list matters: within a folder, ecosystems are
tried and built in list order, so language ecosystems come first, then `make`, then the packaging formats.

| Field | Required | Meaning |
|---|:-:|---|
| `id` | ✅ | lower-case id |
| `label` | ✅ | human-readable name |
| `os` | ✅ | any of `linux`, `macos`, `windows` |
| `match(names)` | ✅ | `names` is a `Set` of the file and folder names in the folder |
| `detect(ctx)` | ✅ | see [Detection](#detection) |
| `requires(p, b)` | | see [Required tools](#required-tools) |
| `plan(p, b)` | ✅ | see [The plan](#the-plan) |
| `fallback` | | `true`: only used when no language ecosystem was found in the same folder (as `make`) |
| `passive` | | `true`: a packaging format that sits next to a language project and does not count for the fallback rule (as `docker`) |

## Detection

`detect(ctx)` gets a context for one folder:

| Member | Value |
|---|---|
| `ctx.dir` | absolute path of the folder |
| `ctx.rel` | the folder relative to `path`, `''` for `path` itself |
| `ctx.root` | absolute path of the scan root (`path`) |
| `ctx.names` | the same `Set` of names `match` got |
| `ctx.env` | the runner probe: `os`, `arch`, `repository`, `sha`, `isRoot`, `has(tool)`, … |
| `ctx.has(name)` | whether a file or folder exists; `name` may be a relative path such as `debian/rules` |
| `ctx.read(name)` | the file's text, or `null` (cached) |
| `ctx.json(name)` | the parsed JSON file, or `null` when missing or invalid |
| `ctx.toml(name)` | the parsed TOML file, or `null` |
| `ctx.findUp(names)` | the nearest of `names`, from the folder up to the scan root, or `null` |
| `ctx.versionFile(names)` | the first non-comment line of the nearest of `names` (`.nvmrc`-style files) |
| `ctx.toolVersions()` | the nearest `.tool-versions` as `{ tool: version }` |

It returns `null` when the files are not a project after all, or an object:

| Key | Meaning |
|---|---|
| `name` | package name; defaults to the folder name |
| `version` | package version, or `null` |
| `claims` | `true` hides projects of the same ecosystem below this folder (workspaces, multi-module builds) |
| `toolchain` | the tools and versions it needs, see [Toolchains](#toolchains) |
| `meta` | anything the plan needs later; it is also part of the `projects` output, so keep it JSON |
| `runsOn` | a runner label, when the default `ubuntu-latest` does not fit (as for .NET Framework) |
| `skip` | a reason string: the project is listed but not built (a Ruby app without a gemspec) |

Throwing in `detect` is safe: the scan reports a warning and goes on.

## Toolchains

`toolchain` maps a tool to the version the project asks for: `{ node: '20' }`. A key with `null` means "needs
this tool, any version": the default is installed when the tool is missing.

Only the keys of the [toolchain table](Toolchains-and-Runners.md#toolchains) are installed. Other keys, like
`zig` above, appear in the log but nothing sets them up; the tool must then be on the runner, and `requires`
makes a missing one fail clearly.

Teaching the action to install a new tool takes three changes:

1. an entry in `TOOLCHAINS` in `src/detect.js`: its key, the output name, the programs that show it is
   installed, the default version, and how several projects combine (`max`, `first`, `union`, or a flag);
2. a setup step in `action.yml`, using a setup action pinned to a full commit SHA, guarded like the others with
   `inputs.mode == 'build' && inputs.setup-toolchains == 'true' && steps.detect.outputs.<output> != ''`;
3. a test in `test/detect.test.js` for the plan value.

## Required tools

`requires(p, b)` returns groups of alternatives. Every group needs one tool that is present:

```js
requires: () => [['java'], ['mvn', './mvnw', 'mvnw.cmd']],   // Java, and Maven or its wrapper
```

Names starting with `./`, and `.cmd` or `.bat` names, are checked as files in the project folder; others are
looked up on `PATH`. When a group has none, the project fails with `required tool not found on PATH: mvn or
./mvnw or mvnw.cmd` before any command runs.

## The plan

`plan(p, b)` gets the project (`p`, the detection result plus `id`, `path`, `dir` and `config`) and a build
context (`b`). It returns:

| Key | Meaning |
|---|---|
| `setup`, `install`, `build`, `test`, `package` | lists of steps, run in that order; `test` only with `run-tests` |
| `artifacts` | globs relative to the project folder, or `{ glob, fresh: true }` to take only files changed during this build |
| `env` | environment variables for every command of the project |

Missing keys are empty. A step is one of:

| Step | Example |
|---|---|
| argument list | `['cargo', 'build', '--release']` |
| shell command | `'make dist'` |
| object | `{ run: ['mix', 'compile'], env: { MIX_ENV: 'prod' }, cwd: '…', optional: true, name: '…' }` |
| function | `{ name: 'collect binaries', fn: (b) => { … } }` (may be `async`) |

Files written to `b.outDir` are collected automatically, so prefer tools that can write there
(`--out-dir`, `-o`, `--pack-destination`). Use `artifacts` for tools that write to their own folders.

The build context `b`:

| Member | Value |
|---|---|
| `b.dir` | the project folder |
| `b.outDir` | `<output-dir>/<ecosystem>`, where packages go |
| `b.outRoot` | the output folder |
| `b.inputs` | the parsed inputs: `runTests`, `goTargets`, `dockerSave`, `version`, … |
| `b.version` | the resolved [version](Inputs-and-Outputs.md#version), or `''` |
| `b.shortSha` | the first 7 characters of the commit, or `''` |
| `b.env` | the runner probe, as in detection |
| `b.isWin` | `true` on Windows |
| `b.run(cmd, opts)` | runs a step; throws on failure, or returns `false` with `optional: true` |
| `b.capture(file, args, opts)` | runs a program and returns its standard output |
| `b.which(tool)`, `b.has(tool)` | looks a tool up on the current `PATH` (after the setup steps) |
| `b.log` | `info`, `notice`, `warn`, `error` |
| `b.state` | an object shared by the project's steps; image references pushed to `b.state.images` end up in the `docker-images` output |

The plan runs on the build runner, so it may look at the machine (`b.has('docker')`), while `detect` should
only read files: it also runs in detect mode, on a runner that may not be the one that builds.

## Checklist

1. Write the module, in its own file or in the family file it belongs to (`native.js`, `packaging.js`, …),
   and register it in `src/ecosystems/index.js`.
2. Add a small fixture project under `test/fixtures/<id>-<kind>/`, one that builds in seconds. Layouts that
   only need to be detected go under `test/fixtures/detect-only/`.
3. Add the fixture's project id to the list in `test/detect.test.js`, and assertions for its name, version and
   toolchain.
4. Run `npm test`, then build the fixture: `node src/main.js build --path test/fixtures/<fixture> --run-tests`.
5. CI's e2e job builds every fixture it detects, on the runner its `runs-on` names, so the tool has to be on
   that runner or installed by a setup step.
6. Document it: the `ecosystems` input description in `action.yml`, the table in `README.md`, and a
   `### <id>` section plus a table row in `docs/wiki/Ecosystems.md`. The wiki test fails when an ecosystem has
   no section there.
7. Open a pull request. A new ecosystem is a minor release: see [Versions and releases](Versions-and-Releases.md).
