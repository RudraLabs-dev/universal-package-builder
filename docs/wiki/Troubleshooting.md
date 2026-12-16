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
[run it locally](Running-Locally.md).

## Messages

### Errors that stop the step at once

| Message | What to do |
|---|---|
| `path '…' does not exist` | [`path`](Inputs-and-Outputs.md#path) is relative to the workspace. Did the checkout use another `path`? |
| `unknown project id(s): x. Detected: …` | Use an id from the list in the message. Ids look like `node:apps/web`; the root is `node:.`. |
| `config file … is not valid JSON` | JSON allows no comments and no trailing commas. |
| `config file '…' not found` | The [`config`](Inputs-and-Outputs.md#config) input is relative to the workspace. |
| `mode must be 'detect' or 'build'` | Fix the `mode` input. |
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

## Still stuck?

Run with the environment variable `UPB_DEBUG=1` on the action's step to print stack traces:

```yaml
- uses: RudraLabs-dev/universal-package-builder@v1
  env:
    UPB_DEBUG: '1'
```

Then open an [issue](https://github.com/RudraLabs-dev/universal-package-builder/issues) with the action's
version, the detection list, the step log of the failing project and, if you can, the layout of the repository.
