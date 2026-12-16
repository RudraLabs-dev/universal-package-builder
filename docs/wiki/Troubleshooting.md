# Troubleshooting

## Read the log in this order

1. **The detection list** near the top of the build step: every project found, its package manager, the
   versions it asked for and its runner. A project missing here was not detected; see
   [A project is not detected](#a-project-is-not-detected).
2. **The toolchain plan** right below it: which versions are installed. See
   [The wrong toolchain version is used](#the-wrong-toolchain-version-is-used).
3. **The project's log group**, `📦 <id> — …`: every command is printed as `$ <command>` before it runs, so
   the last one before the error is the one that failed.
4. **The job summary**: one row per project with its result and the first part of its error.

To see what would be built without building anything, run the action with `mode: detect`, or
[run it locally](Running-Locally.md). For publish mode, see [Publishing fails](#publishing-fails).

## Messages

### Errors that stop the step at once

| Message | What to do |
|---|---|
| `path '…' does not exist` | [`path`](Inputs-and-Outputs.md#path) is relative to the workspace. Did the checkout use another `path`? |
| `unknown project id(s): x. Detected: …` | Use an id from the list in the message. Ids look like `node:apps/web`; the root is `node:.`. |
| `config file … is not valid JSON` | JSON allows no comments and no trailing commas. |
| `config file '…' not found` | The [`config`](Inputs-and-Outputs.md#config) input is relative to the workspace. |
| `mode must be 'detect', 'build' or 'publish'` | Fix the `mode` input. |
| `output-dir must not be the workspace root` | Use a folder such as `_packages` or `dist-packages`. |

### A project fails

| Message | What to do |
|---|---|
| `required tool not found on PATH: X` | With `setup-toolchains: false`, install X on the runner. Otherwise X is a tool the action does not install (CMake, Swift, `make`, Docker, `dpkg-buildpackage`, Bun): add a step that installs it, or build on a runner that has it. See [Toolchains](Toolchains-and-Runners.md#toolchains). |
| `command failed (exit code N): <command>` | The build tool itself failed. Its output is right above. Run the same command locally in the project folder. |
| `docker is installed but its daemon is not reachable — …` | Container images need a running engine: use `ubuntu-latest`, or start the daemon on a self-hosted runner. |
| `` `image` is set for this spec, but neither docker nor podman is installed `` | RPM builds with an `image` need Docker or Podman. |
| `rpmbuild is not installed, and there is no dnf or yum to install it` | The build image has neither `rpm-build` nor dnf or yum (an openSUSE image, say). Use an image with `rpm-build` installed, or a dnf- or yum-based one. On the runner itself, install the package that has `rpmbuild` and `rpmspec`. |
| `<spec>: source X is neither next to the spec nor a URL` | Put the file next to the spec, give a URL, or let the action make `Source0` (it has to be a tarball). |
| `` `tar` is required to archive build output but was not found on PATH `` | Install `tar` (it is on all GitHub-hosted runners). |
| `python was not found on PATH` | No Python on the runner and setup disabled: install Python or keep `setup-toolchains: true`. |

### Warnings and notices

| Message | Meaning |
|---|---|
| `No buildable project found. Check path, max-depth, ecosystems or exclude.` | Nothing was detected. See below. |
| `<id>: optional step failed (…)` | A step that may fail did (for example `composer validate`, `apt-get build-dep`, packaging a crate). The build went on. |
| `<id>: build succeeded, no package files produced` | The build worked, but nothing was collected. See [Packages are missing](#packages-are-missing). |
| `every package is private and no dist/ build/ out/ folder exists — nothing to package` | A private Node.js app with no build output folder. |
| `library module (no 'package main') — compiled, nothing to package` | Go libraries ship as source. |
| `GoReleaser config found but goreleaser is not installed — using plain 'go build'` | Install GoReleaser before the action to use it. |
| `no install() rules and no CPack — add include(CPack) to produce packages` | The CMake project builds but defines nothing to install. |
| `library package (no executable products) — compiled, nothing to package` | A Swift library. |
| `could not create a build venv (…); falling back to python` | The Python build tools are installed into the system Python instead. |
| `output-dir … already exists and was not created by this action; existing files are kept` | The folder was there before; nothing in it is deleted. |
| `<eco>: detection failed in <folder>: …` | A manifest could not be read; the scan went on without it. |
| `sbom must be true, false, spdx, cyclonedx or both (got '…')` | The [`sbom`](Inputs-and-Outputs.md#sbom) input has another value. Nothing was built. |
| `Could not prune the uv cache (…); it is saved as it is` | `uv cache prune --ci` failed before the [dependency cache](Toolchains-and-Runners.md#caching) was saved. The build is not affected. |

Projects can also end as **skipped**, with the reason in the summary: `skip` in the configuration, a Ruby
application without a gemspec, a Poetry project with `package-mode = false`, or an ecosystem that does not run
on this OS (`not buildable on windows — run it on 'ubuntu-latest'`).

## A project is not detected

Check, in this order:

1. **Depth.** The project is deeper than [`max-depth`](Inputs-and-Outputs.md#max-depth) (3) below `path`.
2. **Skipped folders.** It lives inside a hidden folder or one of `node_modules`, `bower_components`,
   `vendor`, `target`, `build`, `dist`, `out`, `bin`, `obj`, `venv`, `env`, `__pycache__`, `site-packages`,
   `coverage`, `Pods`, `deps`, `_build`, `tmp`, `temp`. A project in `tools/build/` is never found; move it or
   build it with `path: tools/build`.
3. **Excludes.** The `exclude` input or the configuration's `exclude` matches the folder.
4. **A workspace above it.** A project that claims its folder hides **every** project of the same ecosystem
   below it, members or not. A Maven reactor at the root hides an unrelated `pom.xml` in `tools/`. Build that one
   in its own run with `path: tools/…`.
5. **The fallback rule.** A `Makefile` next to a language project is not built separately.
6. **Not a project.** A `pyproject.toml` that only configures tools, a `CMakeLists.txt` without `project()`, a
   `Cargo.toml` without `[package]` or `[workspace]`, a `.spec` file without `Name:` and `Version:`.
7. **The `ecosystems` input** leaves the ecosystem out.

The [scan rules](How-It-Works.md#which-directories-are-scanned) explain each of these in detail.

## The wrong toolchain version is used

* Look at the detection list: does the project show the version you expect? If not, the version file is not
  where the action looks. Files are searched from the project folder up to `path`, not above it.
* `engines.node: ">=18"` and `requires-python: ">=3.9"` name no version, on purpose: the runner's version
  satisfies them. Pin one with `.nvmrc` or `.python-version`.
* Several projects in one job share one version of each tool. See
  [Several projects in one job](Toolchains-and-Runners.md#several-projects-in-one-job).
* Force a version for one project with `toolchain` in the [configuration](Configuration.md#common-keys).
* **Gradle:** when nothing pins Java, the action picks the newest JDK the wrapper's Gradle runs on. When you pin
  a newer JDK than the wrapper supports, Gradle fails with errors such as `Unsupported class file major
  version`: upgrade the wrapper or pin an older JDK.

## Lockfile errors

The install step uses the lockfile without changing it (`npm ci`, `pnpm install --frozen-lockfile`,
`yarn install --immutable`, `bun install --frozen-lockfile`, `cargo … --locked`). When the lockfile does not
match the manifest, these commands fail, which is what you want in CI. Run the install locally and commit the
updated lockfile.

A lockfile counts only when it sits next to the `package.json` that is built (for a workspace, the root's). A
lockfile further up, from another project, still decides the package manager, but the install then runs
without the frozen flag (`npm install` instead of `npm ci`).

## SBOMs

| Message | Meaning |
|---|---|
| `syft_1.57.2_<os>_<arch>.<ext> does not match its pinned SHA-256 (expected …, got …)` | The download is not the published Syft release: a proxy that rewrites downloads, or a broken transfer. Nothing was run. Re-run; if it persists, put `syft` 1.57.2 on `PATH`. |
| `no Syft 1.57.2 download is pinned for <os>/<arch>; put syft 1.57.2 on PATH` | Syft is pinned for Linux and macOS on x64 and arm64, and Windows on x64. Install it yourself on other runners. |
| `could not download https://github.com/anchore/syft/…` | The runner cannot reach GitHub's release downloads. Allow `github.com` and `release-assets.githubusercontent.com`, or put `syft` 1.57.2 on `PATH`. |
| `command failed (…): …/syft scan …` | Syft failed; its message is just above. For an image project, Syft needs to reach the Docker or Podman engine that built the image. |

A project that built nothing (a Go library, say) gets no SBOM. An SBOM that lists only the project itself
means Syft found no lockfile; see [what an SBOM lists](Inputs-and-Outputs.md#sbom).

## The dependency cache

The `Dependency cache:` line at the top of the build step, and the summary row of the same name, say what
happened:

| Line | Meaning |
|---|---|
| `npm, pip: restored` | The exact key was found; nothing is saved after the build. |
| `npm, pip: restored from an older cache; saved again after the build` | A lockfile changed. The newest cache of the same tools on the same system was restored, and a new one is saved. |
| `npm, pip: no cache yet; what the build downloads is saved` | The first run, or caches were deleted or expired (GitHub drops caches not used for 7 days). |
| `the build downloaded nothing, so there is nothing to save` | The folders stayed empty, for example because the project has no dependencies. |

When a build fails only with the cache, rule it out with `cache: false`, then delete the caches whose keys start
with `upb-` under **Actions → Caches** (or with `gh cache delete`). Nothing is saved after a failed build, so a
broken download is not kept.

## Packages are missing

* **The tool wrote them somewhere else.** Most ecosystems collect from fixed places (see
  [Ecosystems](Ecosystems.md)). A custom build that writes to `release/` needs
  [`artifacts`](Configuration.md#choosing-the-files-to-collect).
* **Node.js:** private packages are not packed. A private app is archived only when it has `dist/`, `build/`
  or `out/`.
* **Rust:** only `[[bin]]` targets and publishable libraries produce files. A library with a path dependency
  that has no version cannot be packaged (an optional step, so only a warning).
* **Docker:** images stay in the runner's engine; they become files only with [`docker-save`](Inputs-and-Outputs.md#docker-save).
* **Hidden files** (names starting with `.`) are not uploaded by `actions/upload-artifact`.

## Artifact uploads clash

`actions/upload-artifact` refuses a second upload with the same name in a run (`an artifact with this name
already exists`). The default name, `packages-<os>-<arch>`, gets `-<project id>` when exactly one project is
selected (with `project`, or because only one was found), so matrix jobs do not clash. Set [`artifact-name`](Inputs-and-Outputs.md#artifact-name) yourself when
the same project builds twice on the same OS and architecture, or when you call the action twice in one job.

## macOS jobs wait or get cancelled

GitHub runs at most 5 macOS jobs at the same time per account on the Free, Pro and Team plans (50 on
Enterprise). More macOS jobs wait in the queue, and when GitHub is short of macOS machines they can be cancelled.
Keep macOS matrices small, put several projects in one macOS job, and re-run failed jobs. Docker is not available
on macOS runners, so `docker` projects are skipped there.

## Debian and RPM builds

* **Debian:** build dependencies are installed with `apt-get build-dep` only when the job is root or has
  `sudo`. Without either, install them in an earlier step. The `.deb` files are written next to the source
  folder, as `dpkg-buildpackage` always does, and collected from there.
* **RPM:** `BuildRequires` that the image's repositories do not have make `dnf builddep` fail. Build in an image
  whose repositories have them, for example your own image with the extra repositories (EPEL, CRB) enabled, set
  with `image` in the [configuration](Configuration.md#ecosystem-keys).

## Publishing fails

In publish mode, read the `🚀 <registry> → <destination>` groups: each names the credential it uses, prints
every client command, and ends with one line per package. A [dry run](Publishing.md#dry-runs-and-pull-requests)
shows the same without uploading.

| Message | What to do |
|---|---|
| `refusing to publish from a pull_request event` | Publish from a `push`, `release` or `workflow_dispatch` run. On pull requests, set `dry-run: true`. |
| `output-dir '…' does not exist: download the build's artifact into it first` | The `path` of `actions/download-artifact` must be the [`output-dir`](Inputs-and-Outputs.md#output-dir) (`_packages` by default). |
| `the checksum check failed, so nothing was published` | A file changed after the build. If a step between build and publish rewrites files on purpose (signing, say), write a new `SHA256SUMS` after it. |
| `nothing to publish: … has no file for …` | The artifact holds no package for those targets. Images need [`docker-save: true`](Inputs-and-Outputs.md#docker-save) in the build. |
| `no credential for <registry>: set …` | Pass the token in the step's `env:`, or set up [trusted publishing](Publishing.md#trusted-publishing) and give the job `id-token: write`. |
| `… refused the trusted publishing exchange (HTTP 4xx): …` | The trusted publisher on the registry does not match this run. Compare owner, repository, workflow file name and environment, character by character. For NuGet, [`nuget-user`](Inputs-and-Outputs.md#nuget-user) must be the policy owner's profile name. |
| npm fails with `ENEEDAUTH`, `E401`, `E403` or `E404` under trusted publishing | Same as above: npm got no upload token for the package. Check its *Trusted Publisher* settings on npmjs.com. |
| npm fails with `E402 Payment Required` | A scoped package is private by default: add `"publishConfig": { "access": "public" }` to its `package.json`. |
| `npm moves "latest" only forward and X is newer than Y` | Publishing a fix for an older line: set [`npm-tag`](Inputs-and-Outputs.md#npm-tag), for example `v1`. |
| `package.json sends X to … (publishConfig.registry), but npm-registry is …` | Publish that package in a step whose `npm-registry` is the one in its `package.json`. |
| `twine check: …` | The package metadata does not pass `twine check`, often the README markup. Fix it in the project and build again. |
| `the release already has a different X (sha256 …)` | The release already has a file of that name with other content. Release a new version, or delete the asset first. |
| `two different files are named X` | Two artifacts have a file with the same name, and release assets are flat. Rename one in its build. For an SBOM, the project was built with [`sbom`](Inputs-and-Outputs.md#sbom) on several runners: turn it on in one of them. |
| `github-release needs a tag` | The run is not for a tag: set [`release-tag`](Inputs-and-Outputs.md#release-tag). |
| `tag X does not exist in owner/repo: push the tag first` | Releases are made for existing tags only. |
| `X would also be pushed from Y` | Two image tarballs have the same name and tag, typically one per runner architecture. Give each its own tag, or build a multi-platform image with `docker/build-push-action`. |
| `denied: permission_denied: write_package` | Give the job `packages: write`. A package that belongs to another repository must also grant this one access, in the package's settings. |
| `release X is immutable: new assets cannot be added to it` | An immutable release takes no files once published. Let publish mode create the release (it uploads before it publishes), or upload before publishing it yourself. |
| `npm trusted publishing needs Node 22.14 or later` | Keep `setup-toolchains: true` (it then sets up Node.js 24), or set up Node.js yourself. |
| `Python is not on PATH; it is needed to run twine` | Keep `setup-toolchains: true`, or set up Python before the step. |

A failed publish job can usually be re-run as it is: what went out the first time is reported as `exists`.

## Still stuck?

Run with the environment variable `UPB_DEBUG=1` on the action's step to print stack traces:

```yaml
- uses: RudraLabs-dev/universal-package-builder@v1
  env:
    UPB_DEBUG: '1'
```

Then open an [issue](https://github.com/RudraLabs-dev/universal-package-builder/issues) with the action's
version, the detection list, the step log of the failing project and, if you can, the layout of the repository.
