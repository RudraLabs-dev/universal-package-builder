# Getting started

This page takes you from nothing to packages on every push, and explains what the first run shows you.

## 1. Add a workflow

Create `.github/workflows/packages.yml`:

```yaml
name: Packages

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read          # the action needs nothing more to build

jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false   # build scripts cannot read the token from .git/config
      - id: pkg
        uses: RudraLabs-dev/universal-package-builder@v1
        with:
          run-tests: true
```

`ubuntu-latest` is the best default: it can build every ecosystem, including container images, Debian and
RPM packages. Use the [matrix pattern](Workflow-Recipes.md#monorepo-detect-once-fan-out) when some projects
need Windows or macOS.

## 2. Read the first run

Open the run of the `package` job. The steps you see are the action's own:

| Step | What it tells you |
|---|---|
| **Detect projects and environment** | Every project found, its ecosystem, name and version, the toolchain it asked for and the runner it needs. At the end, the toolchain setup plan. |
| **Set up Node.js 20**, **Set up Java 21 (temurin)**, … | Only the setup steps the plan needs. Steps for toolchains nobody needs are skipped. |
| **Build packages** | One collapsible log group per project, with every command printed as `$ command`. Then a ✔ line per package file. |
| **Upload packages** | The artifact upload (skipped when nothing was produced). |

A detection line reads like this:

```text
Detected 3 project(s):
  • node:.                           Node.js (pnpm)             web-app@2.4.0  (node 20; runs-on ubuntu-latest)
  • python:tools/cli                 Python (uv)                acme-cli@0.9.1  (python 3.12; runs-on ubuntu-latest)
  • docker:.                         Container image            acme  (runner default; runs-on ubuntu-latest)

Toolchain setup plan: node-version=20  python-version=3.12  setup-uv=true
```

The first column is the **project id**, `<ecosystem>:<path>`. You use it to build one project
(`project:` input), to configure it ([Configuration](Configuration.md)) and to read the matrix.

The job page also gets a summary: the runner, the trigger, the tools found on `PATH`, and a results table with
the status, the packages and the time of every project.

## 3. Find the packages

The packages are collected in `_packages/` in the workspace, one folder per ecosystem:

```text
_packages/
├── .package-builder-output     marker: this folder belongs to the action
├── SHA256SUMS                  sha256 of every package, relative paths
├── node/
│   └── web-app-2.4.0.tgz
├── python/
│   ├── acme_cli-0.9.1-py3-none-any.whl
│   └── acme_cli-0.9.1.tar.gz
└── docker/                     only with docker-save: true
```

The same folder is uploaded as the workflow artifact **`packages-linux-x64`** (`packages-<os>-<arch>`, plus
`-<project id>` when exactly one project was selected). Download it from the run page, or with
`actions/download-artifact` in a later job.

## 4. Use the packages in later steps

The step outputs describe what was built, so later steps do not have to guess file names:

```yaml
      - name: Show what was built
        env:
          COUNT: ${{ steps.pkg.outputs.count }}
          FILES: ${{ steps.pkg.outputs.artifact-paths }}
          DIR: ${{ steps.pkg.outputs.output-dir }}
        run: |
          echo "$COUNT package file(s) in $DIR"
          echo "$FILES"
          cat "$DIR/SHA256SUMS"
```

* `artifact-paths`: one absolute path per line.
* `artifacts`: JSON, `[{project, ecosystem, file, size, sha256}]`, for `fromJSON()` or `jq`.
* `failed`: the ids of the projects that failed. The step itself also fails when any project failed.

All inputs and outputs are listed in [Inputs and outputs](Inputs-and-Outputs.md).

## 5. Narrow down what is built

By default the whole repository is scanned, three directory levels deep. To change that:

| You want to | Do this |
|---|---|
| scan one sub-folder | `path: services/api` |
| skip folders | `exclude: 'examples/**, docs/**'` |
| build only some ecosystems | `ecosystems: node,python` |
| build only some projects | `project: 'node:., python:tools/cli'` |
| skip one project for good, with a reason | `"skip": "dev-only image"` in [the config file](Configuration.md) |
| scan deeper | `max-depth: 5` |

To see what would be built without building anything, run with `mode: detect`, or on your machine with
`node src/main.js detect --path .` ([Running locally](Running-Locally.md)).

## 6. Typical next steps

* Many projects or several operating systems: [detect once, fan out](Workflow-Recipes.md#monorepo-detect-once-fan-out).
* Releases on tags with provenance: [release recipe](Workflow-Recipes.md#release-on-a-tag-with-provenance).
* Publish to npm, PyPI, NuGet, RubyGems or ghcr.io from a second job: [Publishing](Publishing.md).
* Change commands, versions or artifacts of one project: [Configuration](Configuration.md).
* Something failed: [Troubleshooting](Troubleshooting.md).
