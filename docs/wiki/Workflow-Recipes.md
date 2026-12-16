# Workflow recipes

Complete workflows to copy. They use readable tags (`@v7`, `@v1`); see [Security](Security.md#pin-what-you-run)
for pinning them to commit SHAs. Ready-to-copy, SHA-pinned versions of the first four live in
[`examples/`](https://github.com/RudraLabs-dev/universal-package-builder/tree/main/examples).

* [One job for the whole repository](#one-job-for-the-whole-repository)
* [Monorepo: detect once, fan out](#monorepo-detect-once-fan-out)
* [Release on a tag with provenance](#release-on-a-tag-with-provenance)
* [Publish to npm, PyPI and other registries](#publish-to-npm-pypi-and-other-registries)
* [The same project on Linux, Windows and macOS](#the-same-project-on-linux-windows-and-macos)
* [Go binaries for several platforms](#go-binaries-for-several-platforms)
* [Push container images to GitHub Container Registry](#push-container-images-to-github-container-registry)
* [Self-hosted runners](#self-hosted-runners)
* [Use your own cache](#use-your-own-cache)
* [Pull requests from forks](#pull-requests-from-forks)
* [Run only when relevant files change](#run-only-when-relevant-files-change)

## One job for the whole repository

The simplest setup. Good for single-project repositories and small polyglot ones whose projects all build
on Linux.

```yaml
name: Packages

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          run-tests: true
```

In one job, each toolchain is set up once. If two projects pin different versions of the same toolchain,
the job gets the highest Node.js, Java and Go version, the first one of the others, and every .NET SDK
asked for ([details](Toolchains-and-Runners.md#several-projects-in-one-job)). When that is not good enough,
use the next recipe.

## Monorepo: detect once, fan out

`mode: detect` scans the repository without setting up or building anything, and returns a matrix with one
entry per project, including the runner the project needs. Each project then builds in its own job.

```yaml
name: Packages

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  detect:
    runs-on: ubuntu-latest
    outputs:
      matrix: ${{ steps.scan.outputs.matrix }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - id: scan
        uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: detect

  build:
    needs: detect
    if: needs.detect.outputs.matrix != '[]'
    name: ${{ matrix.id }}
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.detect.outputs.matrix) }}
    runs-on: ${{ matrix.runs-on }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          project: ${{ matrix.id }}
          run-tests: true
```

What the matrix contains:

```json
[
  { "id": "node:web",             "ecosystem": "node",   "path": "web",           "name": "web",       "runs-on": "ubuntu-latest" },
  { "id": "python:tools/cli",     "ecosystem": "python", "path": "tools/cli",     "name": "acme-cli",  "runs-on": "ubuntu-latest" },
  { "id": "dotnet:src/LegacyApp", "ecosystem": "dotnet", "path": "src/LegacyApp", "name": "LegacyApp", "runs-on": "windows-latest" }
]
```

Notes:

* The `if:` guard matters: GitHub fails a workflow whose matrix is empty.
* Projects skipped in the [config file](Configuration.md) are left out of the matrix.
* `runs-on` comes from the ecosystem (`ubuntu-latest` whenever Linux can build it), from the project
  (`.NET Framework` targets go to `windows-latest`) or from `"runs-on"` in the config file.
* Each job uploads its own artifact, `packages-<os>-<arch>-<project id>`, so names never collide.

To gather every package in a later job, download all those artifacts into one folder. Every artifact has its
own `SHA256SUMS`, so write a combined one:

```yaml
  collect:
    needs: build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/download-artifact@v8
        with:
          pattern: packages-*
          path: packages
          merge-multiple: true
      - name: Combined checksums
        working-directory: packages
        run: |
          rm -f SHA256SUMS
          find . -type f ! -name '.*' -printf '%P\0' | sort -z | xargs -0 sha256sum > SHA256SUMS
          cat SHA256SUMS
```

## Release on a tag with provenance

On a `v1.2.3` tag, build everything with `1.2.3` as the version, with an [SBOM](Inputs-and-Outputs.md#sbom) for
each project, attest SLSA build provenance for every package and SBOM, and attach them to a GitHub release with
[publish mode](Publishing.md#github-releases).

The work is split in two jobs on purpose. The **build** job runs your build scripts and your dependencies'
install scripts, so it gets no write permission and no secrets. The **release** job never runs your code: it
only downloads the finished packages, signs and uploads them.

```yaml
name: Release

on:
  push:
    tags: ['v*']

permissions:
  contents: read

jobs:
  build:
    runs-on: ubuntu-latest
    outputs:
      artifact: ${{ steps.pkg.outputs.artifact-name }}
      count: ${{ steps.pkg.outputs.count }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - id: pkg
        uses: RudraLabs-dev/universal-package-builder@v1
        with:
          run-tests: true
          sbom: true
          go-targets: linux/amd64,linux/arm64,darwin/arm64,windows/amd64

  release:
    needs: build
    if: needs.build.outputs.count != '0'
    runs-on: ubuntu-latest
    permissions:
      contents: write        # create the release and upload the assets
      id-token: write        # sign the provenance
      attestations: write    # store the provenance
    steps:
      - uses: actions/download-artifact@v8
        with:
          name: ${{ needs.build.outputs.artifact }}
          path: packages
      - uses: actions/attest-build-provenance@v4
        with:
          subject-checksums: packages/SHA256SUMS
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: publish
          output-dir: packages
          publish-to: github-release
```

The release is created as a draft with generated notes, filled, then published, with a `SHA256SUMS` asset.
If an upload fails it stays a draft, and re-running the job finishes it.

What the version does: on a tag build, the tag without its leading `v` becomes the [`version`](Inputs-and-Outputs.md#version).
It is stamped into Docker image tags, Helm charts, nFPM packages, NuGet packages and Go binaries
(`-X main.version`), and every build command sees it as `PACKAGE_VERSION`. Versions that come from your
manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, …) are not rewritten: keep them in step with the tag.

Anyone can then check a downloaded package:

```bash
gh attestation verify web-app-2.4.0.tgz --repo OWNER/REPO
```

Release assets are named after the file, without the ecosystem folder. If two ecosystems produce files with
the same name (a Go and a Rust binary both called `cli`, say), rename one in its build or
[artifacts](Configuration.md#common-keys) configuration.

## Publish to npm, PyPI and other registries

The same two jobs, with registries next to the release. With [trusted publishing](Publishing.md#trusted-publishing)
set up on each registry, no token is stored anywhere:

```yaml
  publish:
    needs: build
    runs-on: ubuntu-latest
    environment: release
    permissions:
      contents: write        # the GitHub release
      id-token: write        # trusted publishing
    steps:
      - uses: actions/download-artifact@v8
        with:
          name: ${{ needs.build.outputs.artifact }}
          path: _packages
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: publish
          publish-to: npm, pypi, github-release
```

For a registry without trusted publishing, pass a token from a secret in the step's `env:` (`NUGET_API_KEY`,
`GEM_HOST_API_KEY`, …). Versions that are already published are skipped, so the job can be re-run. Everything
about targets, credentials and dist-tags is on the [Publishing](Publishing.md) page; a complete workflow with
images and provenance is
[`examples/publish.yml`](https://github.com/RudraLabs-dev/universal-package-builder/blob/main/examples/publish.yml).

## The same project on Linux, Windows and macOS

```yaml
jobs:
  build:
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, windows-latest, macos-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          path: cli
          run-tests: true
```

The artifact name already contains the OS and the architecture (`packages-windows-x64`, `packages-macos-arm64`),
so the jobs do not collide. A project whose ecosystem cannot build on the runner's OS (a `Dockerfile` on
Windows, say) is reported as skipped, with the runner it needs. For an [SBOM](Inputs-and-Outputs.md#sbom),
set `sbom: ${{ matrix.os == 'ubuntu-latest' }}`: each job would write it under the same name, and a release
takes one file per name.

Free GitHub accounts get only five concurrent macOS jobs, and macOS runners are the ones most often short of
capacity. Keep macOS work in as few jobs as you can.

## Go binaries for several platforms

```yaml
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          go-targets: linux/amd64,linux/arm64,darwin/arm64,windows/amd64
```

Every `package main` of every Go module is built for every target and named `<binary>_<goos>_<goarch>`
(`.exe` on Windows). Targets other than the runner's own are built with `CGO_ENABLED=0`. When `go-targets`
is set, plain `go build` is used even for projects with a GoReleaser configuration.

## Push container images to GitHub Container Registry

Build and test without any credentials; push from a job that only loads the saved images, with
[publish mode](Publishing.md#images).

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    outputs:
      artifact: ${{ steps.pkg.outputs.artifact-name }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - id: pkg
        uses: RudraLabs-dev/universal-package-builder@v1
        with:
          docker-save: true          # images also land in _packages/docker/*.tar

  push-images:
    needs: build
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    permissions:
      packages: write
    steps:
      - uses: actions/download-artifact@v8
        with:
          name: ${{ needs.build.outputs.artifact }}
          path: _packages
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: publish
          publish-to: images
          image-tags: latest        # besides the tag the image was built with
```

The images go to `ghcr.io/<owner>/<image>`, signed in with the job's `GITHUB_TOKEN`. For Docker Hub or
another registry, set [`image-prefix`](Inputs-and-Outputs.md#image-prefix) and pass `REGISTRY_USERNAME` and
`REGISTRY_PASSWORD` in the step's `env:`.

Images are named after the repository (plus the folder for a `Dockerfile` that is not at the root) and
tagged with the version, or the short commit SHA on branch builds. See [docker](Ecosystems.md#docker).
For multi-platform images, use `docker/build-push-action` instead: the action builds for the runner's
platform only.

## Self-hosted runners

```yaml
jobs:
  package:
    runs-on: [self-hosted, linux]
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          setup-toolchains: false
```

With `setup-toolchains: false` no setup action runs: every tool must already be on `PATH`. The job summary
lists the tools the action found. A project whose tools are missing fails with
`required tool not found on PATH: …`, and the other projects still build when `fail-fast: false`.

The action itself needs Node.js 18 or newer on `PATH`. Without it, it installs Node.js 22 with
`actions/setup-node`, which needs network access.

In the matrix pattern, `"runs-on"` in the [config file](Configuration.md) can send a project to a
self-hosted label, for example `"runs-on": "gpu-builder"`. It takes one label.

## Use your own cache

The action caches the downloads of every package manager it runs; see [Caching](Toolchains-and-Runners.md#caching).
To choose the folder, set the tool's variable for the action, and it caches that folder instead of its own:

```yaml
      - uses: RudraLabs-dev/universal-package-builder@v1
        env:
          PIP_CACHE_DIR: ${{ runner.temp }}/pip
```

To manage the cache yourself, turn the action's off and add `actions/cache` before it:

```yaml
      - uses: actions/cache@v6
        with:
          path: ~/.npm
          key: npm-${{ runner.os }}-${{ hashFiles('**/package-lock.json') }}
          restore-keys: npm-${{ runner.os }}-
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          cache: false
```

With `cache: false` the package managers use their usual folders: `~/.npm` for npm, `~/.cache/pip` for pip
on Linux, `~/.local/share/pnpm/store` for pnpm, `~/.cache/yarn` for Yarn 1, `~/.yarn/berry/cache` for
Yarn 2+, `~/.bun/install/cache` for Bun, `~/.cache/uv` for uv, `~/.nuget/packages` for NuGet. Build output,
such as Rust's `target/`, is never cached by the action; cache it the same way if a stale build is a risk you
accept.

## Pull requests from forks

Plain `on: pull_request` is safe for forks: GitHub runs them with a read-only token and no secrets, and that
is all the action needs.

Do **not** build pull request code from `pull_request_target` or `workflow_run` workflows, which run with
your repository's secrets and write token. The action runs the build scripts of whatever it checks out. See
[Security](Security.md).

## Run only when relevant files change

Use the workflow's own path filters:

```yaml
on:
  push:
    branches: [main]
    paths: ['services/**', '.github/workflows/packages.yml']
  pull_request:
    paths: ['services/**', '.github/workflows/packages.yml']
```

To build only the projects a change touches, compute the ids in an earlier step (from the `projects` output
of a `mode: detect` step and a changed-files list) and pass them to `project:`.
