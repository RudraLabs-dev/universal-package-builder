# Security

Building a repository means running its code. This page explains what the action runs, what it downloads,
which permissions it needs, and how to set up workflows so that build scripts never get near your secrets.

## What runs during a build

The action runs the build tools of each project, and those tools run **code from the repository and from its
dependencies**:

* package scripts (`npm run build`, `prepare`, `prepack`), and the install scripts of dependencies
  (`postinstall` in npm packages);
* `setup.py` and PEP 517 build backends, Gradle and Maven plugins, sbt settings, `mix.exs`, Cargo
  `build.rs` scripts, MSBuild targets, CMake scripts, Makefiles, `debian/rules`, RPM spec sections;
* `RUN` instructions of Dockerfiles (with network access);
* the commands of your [configuration file](Configuration.md).

Treat the action like `npm ci && npm run build` on the checked-out commit: whatever the commit can do, the
build can do. Everything below follows from that.

## What it downloads

Besides your dependencies, a build may fetch:

| What | When | From |
|---|---|---|
| Node.js, Python, Java, Go, .NET, Ruby, PHP, Dart, Flutter, Erlang/Elixir, Helm, Gradle, sbt, uv | a setup step runs | the official sources of each setup action |
| the Node.js runtime of the action itself | the runner has no Node.js 18+ | `actions/setup-node` |
| pnpm or Yarn | the project uses them through Corepack | Corepack's download sources, at the version in `packageManager` |
| rustup | a Rust toolchain is needed and the runner has no rustup | `https://sh.rustup.rs` |
| `pip` and `build` | a Python project is built without uv | PyPI, latest versions, into a private virtual environment |
| Hex and Rebar | an Elixir project is built and they are missing | Hex |
| nFPM | an nFPM project is built and `nfpm` is missing | `go install github.com/goreleaser/nfpm/v2/cmd/nfpm@latest` |
| `fedora:latest`, or your `image` | an RPM spec is built in a container | the container registry |
| RPM build dependencies | the spec's `BuildRequires` are missing | the distribution's repositories, with `dnf builddep` |
| Debian build dependencies | a Debian package is built as root or with sudo | the runner's apt repositories, with `apt-get build-dep` |
| URL sources of RPM specs | a `Source` or `Patch` is a URL | that URL |
| `twine` 7.0.0 | publish mode publishes to a Python index | PyPI, into a private virtual environment |
| npm 11.21.3 | publish mode needs a newer npm than the runner's (trusted publishing, `npm-stage`) | the npm registry, into a temporary folder |
| Syft 1.57.2 | [`sbom`](Inputs-and-Outputs.md#sbom) is on and no `syft` 1.57.2 is on `PATH` | the Syft release on GitHub, checked against its pinned SHA-256, into the tool cache |

To make builds repeatable, pin what you can: commit lockfiles, pin `packageManager` with its hash
(`pnpm@9.12.0+sha512.…`), give RPM builds an `image` with a fixed tag or digest, and install tools such as
nFPM or GoReleaser at a fixed version before the action runs.

## Permissions

To detect and build, the action needs **no token** and reads no secrets. Uploading the workflow artifact uses the runner's own
runtime credentials, not `GITHUB_TOKEN`. So the build job needs only:

```yaml
permissions:
  contents: read
```

Check out without leaving the token on disk, so that build scripts cannot pick it up:

```yaml
- uses: actions/checkout@v7
  with:
    persist-credentials: false
```

If a build really needs a secret, for example a token for a private package registry, pass it as `env` of the
action's step only. Every build script of every project in that step can read it, so prefer read-only tokens.

Publish mode needs what its targets need, and nothing more: `contents: write` for a GitHub Release,
`packages: write` for ghcr.io and GitHub Packages, `id-token: write` for trusted publishing. See
[Publishing](Publishing.md#credentials).

## Pull requests

| Trigger | Safe to build the pull request? |
|---|---|
| `pull_request` | **Yes.** Runs from forks get a read-only `GITHUB_TOKEN` and no secrets. |
| `pull_request_target` | **No**, not with a checkout of the pull request's code. The run can use the base repository's secrets, and its token can have write access. |
| `workflow_run` after a pull request | **No**, for the same reason, if it checks out or downloads the pull request's code and has secrets or write permissions. |

The first row is all most repositories need:

```yaml
on:
  pull_request:

permissions:
  contents: read
```

## Build in one job, release in another

Signing, publishing and creating releases need write permissions and often secrets. Keep them away from the
build scripts by using two jobs:

1. **build**: `contents: read`, checks out without credentials, runs the action, uploads the packages.
2. **release**: `needs: build`, downloads the artifact, signs and publishes it. It never checks out or runs the
   repository's code, so its permissions and secrets are never seen by a build script.

The complete workflow is in [Release on a tag with provenance](Workflow-Recipes.md#release-on-a-tag-with-provenance).
The same pattern applies to pushing images and to publishing to package registries, which is what
[publish mode](Publishing.md) is for: it reads only the downloaded files and runs none of the repository's code.

## Publishing safely

* **Prefer trusted publishing to tokens.** A registry that trusts the workflow file and environment needs no
  stored secret, and the upload token it hands out expires within the hour. See
  [Trusted publishing](Publishing.md#trusted-publishing).
* **Use an environment.** `environment: release` on the publish job lets you require a reviewer before
  anything goes out, restrict which branches and tags may deploy, and keep tokens as environment secrets.
  Trusted publishers can require the environment too.
* **Pull requests cannot publish.** Publish mode refuses `pull_request` and `pull_request_target` runs unless
  `dry-run` is on.
* **What was built is what goes out.** Every `SHA256SUMS` is checked before the first upload; one mismatch and
  nothing is published.
* **Each client sees only its own credential**, from a temporary config that is deleted afterwards, and every
  token is masked in the log. See [How credentials are kept apart](Publishing.md#how-credentials-are-kept-apart).
* **No surprises on re-runs.** A version that is already published is left alone, a release asset with other
  content is a failure rather than a silent replacement, and a new GitHub release stays a draft until all its
  files are uploaded.

## Pin what you run

There are three ways to refer to the action:

| You write | Can change under you? |
|---|---|
| `@v1` | Yes, on purpose: it moves to every new `v1.x.y` (no breaking changes). |
| `@v1.1.0` | Not by our process: exact tags are never moved. A repository admin could still move a tag. |
| `@3b2c339a1477956d3d646d1f20920d9336ed5c25 # v1.1.0` | No. A commit cannot change. |

A full commit SHA is the choice for strict supply-chain policies. Let Dependabot keep the pins current; it
also updates the version comment:

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

Inside the action, every third-party action is pinned to a full commit SHA as well, with the version in a
comment. The list is in [Toolchains](Toolchains-and-Runners.md#toolchains); `action.yml` has the SHAs.

## The dependency cache

With [`cache: true`](Inputs-and-Outputs.md#cache), a build restores package downloads that an earlier run of the
repository saved, and saves its own after a build that worked. GitHub keeps caches apart by branch: a run
restores caches of its own branch and of the default branch (a pull request also those of its base branch),
and what a pull request saves stays with that pull request. A cache holds downloads only, never built files.
If a release must not depend on anything an earlier run left behind, set `cache: false` in the release job,
and every dependency is downloaded afresh.

## Provenance and checksums

Every artifact contains a `SHA256SUMS` file. Feed it to `actions/attest-build-provenance` in the release job, as
the [release recipe](Workflow-Recipes.md#release-on-a-tag-with-provenance) does, and anyone can check a
downloaded package:

```bash
gh attestation verify app-1.2.3.tgz --repo OWNER/REPO
```

The attestation proves that the file was built by that workflow, from that commit. It does not prove that the
build scripts are harmless: that is what review and the two-job pattern are for.

With [`sbom`](Inputs-and-Outputs.md#sbom), each project also gets an SPDX or CycloneDX SBOM that lists its
dependencies. The SBOMs are in `SHA256SUMS`, so the same attestation covers them.

## What the action does with your files

* Its own files go to the [output folder](Inputs-and-Outputs.md#output-dir), the runner's temporary folder
  (the dependency cache lives in `$RUNNER_TEMP/upb-cache`), and a `.upb-cmake` build folder in CMake projects. The build tools write where they always do
  (`node_modules/`, `target/`, `../*.deb`).
* It empties the output folder only when the folder holds the marker file of an earlier run, so it never
  deletes files it did not create. The output folder may not be the workspace itself.
* A package never overwrites another one; clashing names get a `-2` suffix.
* A PHP library's `vendor/` folder is moved next to the project folder while the library is archived, and
  moved back afterwards, also when archiving fails.
* RPM builds in a container see the source folder read-only.
* Publish mode reads the output folder and changes nothing in it.

## Reporting a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** in the repository, or follow
[SECURITY.md](https://github.com/RudraLabs-dev/universal-package-builder/blob/main/SECURITY.md). The fact
that the action runs the build scripts of the repository it builds is its purpose, not a vulnerability.

## About this wiki

The wiki pages are generated from `docs/wiki/` in the repository and published by a workflow, so every
change to them goes through a reviewed commit. Edits made directly in the wiki are overwritten by the next
publish.
