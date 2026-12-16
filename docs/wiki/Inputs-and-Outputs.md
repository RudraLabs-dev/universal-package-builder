# Inputs and outputs

Every input is a string, as in all GitHub Actions. Lists take commas or new lines. Booleans accept `true`,
`yes`, `1` or `on`; anything else is false. An empty value means "use the default".

## Inputs

| Input | Default | Used in mode | Summary |
|---|---|---|---|
| [`mode`](#mode) | `build` | all | `build`, `detect` or `publish` |
| [`path`](#path) | `.` | detect, build | directory to scan |
| [`project`](#project) | | detect, build | only these project ids |
| [`ecosystems`](#ecosystems) | `auto` | detect, build | only these ecosystems |
| [`exclude`](#exclude) | | detect, build | directory globs to skip |
| [`max-depth`](#max-depth) | `3` | detect, build | how deep to scan |
| [`run-tests`](#run-tests) | `false` | build | run each project's tests |
| [`setup-toolchains`](#setup-toolchains) | `true` | build, publish | install the toolchains the projects (or the publish clients) need |
| [`cache`](#cache) | `true` | build | Keep downloaded dependencies between runs |
| [`output-dir`](#output-dir) | `_packages` | all | where packages are collected, and read from to publish |
| [`upload-artifacts`](#upload-artifacts) | `true` | build | upload the packages as a workflow artifact |
| [`artifact-name`](#artifact-name) | `packages-<os>-<arch>[-<id>]` | build | artifact name |
| [`retention-days`](#retention-days) | repository default | build | artifact retention |
| [`fail-fast`](#fail-fast) | `true` | build, publish | stop at the first failing project or upload |
| [`version`](#version) | the tag, on tag builds | detect, build | version stamped into packages |
| [`go-targets`](#go-targets) | the runner's platform | build | Go cross-compilation targets |
| [`docker-save`](#docker-save) | `false` | build | also save images as `.tar` files |
| [`sbom`](#sbom) | `false` | build | write an SBOM for each project: `spdx`, `cyclonedx` or both |
| [`config`](#config) | `.github/package-builder.json` | detect, build | per-project configuration file |
| [`publish-to`](#publish-to) | | publish | where to publish: `npm`, `pypi`, `nuget`, `rubygems`, `images`, `helm`, `github-release` |
| [`dry-run`](#dry-run) | `false` | publish | check everything, upload nothing |
| [`skip-existing`](#skip-existing) | `true` | publish | leave versions that are already published alone |
| [`github-token`](#github-token) | the job's `GITHUB_TOKEN` | publish | GitHub Releases, ghcr.io, GitHub Packages |
| [`npm-registry`](#npm-registry) | `https://registry.npmjs.org/` | publish | npm registry |
| [`npm-tag`](#npm-tag) | `latest`, or `next` for prereleases | publish | npm dist-tag |
| [`npm-stage`](#npm-stage) | `false` | publish | `npm stage publish`: approve each version on npmjs.com |
| [`pypi-url`](#pypi-url) | `https://upload.pypi.org/legacy/` | publish | Python package index upload URL |
| [`nuget-source`](#nuget-source) | `https://api.nuget.org/v3/index.json` | publish | NuGet feed |
| [`nuget-user`](#nuget-user) | | publish | nuget.org user, for trusted publishing |
| [`rubygems-host`](#rubygems-host) | `https://rubygems.org` | publish | gem server |
| [`image-prefix`](#image-prefix) | `ghcr.io/<owner>` | publish | registry and namespace for images |
| [`image-tags`](#image-tags) | | publish | extra tags for every image |
| [`chart-prefix`](#chart-prefix) | `ghcr.io/<owner>/charts` | publish | OCI registry and namespace for Helm charts |
| [`release-tag`](#release-tag) | the pushed tag | publish | GitHub Release to upload to |

### mode

* `build` (default): detect, set up the toolchains, build every selected project, collect and upload the packages.
* `detect`: scan only. Sets the [detection outputs](#detection-outputs), writes a summary table of the projects,
  and stops. No toolchain is installed and nothing is built, so the step takes a few seconds. Use it to feed a
  [matrix](Workflow-Recipes.md#monorepo-detect-once-fan-out).
* `publish`: publish the packages found in [`output-dir`](#output-dir) to the targets of
  [`publish-to`](#publish-to). The repository is not scanned and nothing is built: this is meant for a job that
  downloaded the build's artifact. Sets the [publish outputs](#publish-outputs). See [Publishing](Publishing.md).

Any other value fails the step.

### path

Directory to scan, relative to the workspace (`GITHUB_WORKSPACE`). Must exist. It is also the boundary for two
look-ups:

* the default config file, `<path>/.github/package-builder.json` (or `<path>/package-builder.json`);
* version files such as `.nvmrc` or `.tool-versions`, which are searched from each project's directory upward,
  but never above `path`.

Project ids are relative to `path`: with `path: services`, the project in `services/api` has the id `node:api`.

### project

Build only these projects, by id: `project: node:web` or `project: 'node:web, python:tools/cli'`. An id that was
not detected fails the step with the list of ids that were. In the matrix pattern, pass `${{ matrix.id }}`.

Ids have the form `<ecosystem>:<path>`, the path being relative to `path`, with `/` separators, and `.` for
the scan root.

### ecosystems

`auto` (default) or a list of ecosystem ids: `node,python,maven,gradle,sbt,go,rust,dotnet,ruby,php,dart,elixir,swift,cmake,autotools,make,docker,helm,debian,rpm,nfpm`.
Other ecosystems are not detected at all, so they do not appear in the matrix or the outputs.

### exclude

Directory globs to skip, relative to `path`, matched against each directory's path:

| Glob | Skips |
|---|---|
| `examples/**` | `examples/` and everything in it |
| `**/fixtures` | every folder named `fixtures`, at any depth |
| `maven-*` | top-level folders starting with `maven-` (not `a/maven-x`) |
| `{docs,site}/**` | both trees |

`*` and `?` stay inside one path segment, `**` crosses segments, `{a,b}` lists alternatives. A skipped directory
is not entered, so nothing below it is found either. Globs from the config file's `exclude` are added to these.

Some folders are never entered anyway: hidden ones (`.git`, `.github`, …) and dependency or build-output
folders (`node_modules`, `vendor`, `target`, `build`, `dist`, `out`, `bin`, `obj`, …). The full list is in
[How it works](How-It-Works.md#which-directories-are-scanned).

### max-depth

How many directory levels below `path` to scan. `path` itself is level 0; with the default `3`,
`a/b/c/package.json` is found, `a/b/c/d/package.json` is not. Raise it for deep monorepos.

### run-tests

`true` runs the **test** phase of every project before it is packaged. For some ecosystems it also switches the
build command:

| Ecosystem | Without tests | With `run-tests: true` |
|---|---|---|
| Maven | `mvn package -DskipTests` | `mvn verify` |
| Gradle | `gradle assemble` | `gradle build` |
| sbt | `sbt compile package` | `sbt test package` |
| RPM | `rpmbuild -ba --nocheck` | `rpmbuild -ba` (runs `%check`) |
| PHP | no install for libraries | `composer install` + `composer exec phpunit` (needs `phpunit/phpunit` in `require-dev`) |

The test command of each ecosystem is on the [Ecosystems](Ecosystems.md) page. A failing test fails the project.

### setup-toolchains

`true` (default) runs the setup actions the [toolchain plan](Toolchains-and-Runners.md#how-the-plan-is-made)
asks for. In publish mode, the plan covers what the publish clients need instead, such as Python for
`twine`; see [Clients and toolchains](Publishing.md#clients-and-toolchains). `false` runs none of them: every tool must already be on `PATH`, which is what you want on a
provisioned self-hosted runner. A missing tool then fails its project with
`required tool not found on PATH: <tool>`.

### cache

`true` (default) keeps the dependencies that builds download between runs:

* npm, pnpm, Yarn, Bun, pip, uv, Cargo, NuGet, Bundler, Composer, pub and Hex with `actions/cache`, under a
  key made from the manifests and lockfiles of the projects being built. It is saved after a build that
  worked. [Caching](Toolchains-and-Runners.md#caching) lists the folders and the key.
* Maven, Gradle and sbt with `actions/setup-java`, for the first JVM project, when Java is being set up.
* Go with `actions/setup-go`, keyed on the `go.sum` files of the Go projects.

Only downloads are cached. Every package is still built from the checkout: the cache saves time, not results.
The [`cache-hit`](#build-outputs) output says whether the exact key was found. `false` turns all of it off; see
[Use your own cache](Workflow-Recipes.md#use-your-own-cache).

### output-dir

Where packages are collected, relative to the workspace: `<output-dir>/<ecosystem>/<file>`, plus a
`SHA256SUMS` file. Rules that keep your files safe:

* It must not be the workspace root.
* The action marks folders it creates with a `.package-builder-output` file. Only a folder with that marker is
  emptied at the start of a build. An existing folder without it is kept as it is, with a warning.
* It is never scanned for projects.

In publish mode it is where the packages are read from, sub-folders included, so it can hold several
downloaded artifacts side by side. Every `SHA256SUMS` in it is checked first; see
[Checksums](Publishing.md#checksums). Publish mode never deletes or changes anything in it.

### upload-artifacts

`true` (default) uploads `output-dir` with `actions/upload-artifact` when at least one package was produced.
Turn it off when a later step of the same job handles the files, or when you run the action more than once in
a job without distinct [`artifact-name`](#artifact-name)s.

### artifact-name

Default: `packages-<os>-<arch>`, for example `packages-linux-x64` or `packages-macos-arm64`. When exactly one
project is selected (the matrix pattern), its id is appended with unsafe characters replaced by `-`:
`packages-linux-x64-node-web` for `node:web`. Artifact names must be unique within a workflow run.

### retention-days

Days to keep the artifact. Empty means the repository's default (90 days unless changed).

### fail-fast

`true` (default) stops at the first project that fails: the remaining ones are reported as `not-run`. With
`false` every project is attempted and all failures are reported together. Either way the step fails when any
project failed.

In publish mode the same holds for uploads: the first failed upload stops publishing, and the files left are
reported as `not-run`. A GitHub release created by the run then stays a draft.

### version

The version stamped into packages whose version is set at build time:

| Ecosystem | How the version is used |
|---|---|
| Docker | image tag (`<image>:<version>`) and the `org.opencontainers.image.version` label |
| Helm | `helm package --version` |
| nFPM | the `VERSION` environment variable, unless the job already sets one (use `version: ${VERSION}` in `nfpm.yaml`) |
| .NET | `dotnet pack -p:PackageVersion=<version>` |
| Go | `-ldflags "-X main.version=<version>"` (otherwise `dev`) |
| every build command | the `PACKAGE_VERSION` environment variable |

Default: on a tag build, the tag name without a leading `v` before a digit (`v1.2.3` → `1.2.3`,
`release-7` → `release-7`); empty on branch and pull request builds. Versions written in your manifests
(`package.json`, `pyproject.toml`, `Cargo.toml`, `pom.xml`, …) are not changed.

### go-targets

Go cross-compilation targets as `GOOS/GOARCH`: `linux/amd64,linux/arm64,darwin/arm64,windows/amd64`. Default:
the runner's own platform. See [go](Ecosystems.md#go).

### docker-save

`true` also writes every image built from a `Dockerfile` or `Containerfile` to
`<output-dir>/docker/<image>-<tag>.tar` with `docker save` (or `podman save`), so it is uploaded with the other
packages and can be loaded in another job.

### sbom

Writes a software bill of materials for each project that produced a package, next to its packages:

| Value | Files |
|---|---|
| `false` (default) | none |
| `true` or `spdx` | `<package>-<version>.spdx.json`, SPDX 2.3 JSON |
| `cyclonedx` | `<package>-<version>.cdx.json`, CycloneDX JSON |
| `spdx, cyclonedx` | both |

`<version>` is the package's: the [`version`](#version) input for the ecosystems that stamp it into the
package, otherwise the one in the manifest.

The SBOMs are listed in `SHA256SUMS` and the [`artifacts`](#build-outputs) output, are uploaded with the
packages, and become release assets in [publish mode](Publishing.md#github-releases); the registries never
receive them. When two projects of one ecosystem have the same name and version, the second file gets the
project's path added (`web-1.0.0-apps-web.spdx.json`). A project built on several runners writes the same
names on each, and a release takes one file per name: turn `sbom` on in one of those jobs, for example
`sbom: ${{ matrix.os == 'ubuntu-latest' }}`.

They are made with [Syft](https://github.com/anchore/syft) 1.57.2. The action downloads it from the Syft
release on GitHub, checks the archive against the SHA-256 that release published (kept in `src/sbom.js`),
and keeps the binary in the runner's tool cache. A `syft` on `PATH` is used instead only when it is version
1.57.2, which is how air-gapped runners get SBOMs. Syft looks for nothing on the network while it scans.

What an SBOM lists:

* **A project folder** is scanned with the catalogers of its own ecosystem, so an npm package's SBOM lists npm
  packages even when a `pyproject.toml` sits next to its `package.json`. Syft reads the lockfiles and
  manifests, and what the build left in the folder, such as .NET's `*.deps.json` and the jars in `target/`.
  Left out: projects nested in the folder (they get their own SBOM), the output folder, `.git`,
  `node_modules`, and virtual environments (`.venv`, `venv`, `.tox`, `.nox`).
* **A container image project** is scanned as the image it built (`docker:<image>` or `podman:<image>`):
  the operating system's packages and the language packages installed in it.
* Ecosystems without catalogers of their own (CMake, Autotools, Make, Debian, RPM, nFPM, Helm) get everything
  Syft finds in the folder, except GitHub Actions workflows.

An SBOM is only as complete as the lockfiles: commit them. Python needs a lockfile or a requirements file for
the dependencies to appear (`uv.lock`, `poetry.lock`, `pdm.lock`, `Pipfile.lock`, `requirements*.txt`), and
Gradle needs [dependency locking](https://docs.gradle.org/current/userguide/dependency_locking.html)
(`gradle.lockfile`); a Maven SBOM lists the dependencies `pom.xml` declares. A `.syft.yaml` in the project
folder is read by Syft, so a project can tune its own SBOM.

A failing scan fails the project, like any other build step.

### config

Path of the JSON [configuration file](Configuration.md), relative to the workspace. Default: the first that
exists of `<path>/.github/package-builder.json` and `<path>/package-builder.json`. A file given here that does
not exist, or any config file that is not valid JSON, fails the step.

### publish-to

Where to publish, comma separated. Required in publish mode.

| Target | Publishes | Default destination |
|---|---|---|
| `npm` | npm tarballs | [`npm-registry`](#npm-registry) |
| `pypi` | wheels and sdists | [`pypi-url`](#pypi-url) |
| `nuget` | `.nupkg` files | [`nuget-source`](#nuget-source) |
| `rubygems` | `.gem` files | [`rubygems-host`](#rubygems-host) |
| `images` | image tarballs from [`docker-save`](#docker-save) | [`image-prefix`](#image-prefix) |
| `helm` | chart `.tgz` files | [`chart-prefix`](#chart-prefix) |
| `github-release` | every file except image tarballs | [`release-tag`](#release-tag) |

They always run in the order of this table. An unknown target fails the step; a target with no file is a
warning. See [What goes where](Publishing.md#what-goes-where).

### dry-run

`true` does everything but the uploads: checks the checksums and credentials, sets up the clients, runs
`twine check` and `npm publish --dry-run`, looks up what is already published, and reports each package as
`dry-run` or `exists`. It is the only way to run publish mode on a pull request. See
[Dry runs and pull requests](Publishing.md#dry-runs-and-pull-requests).

### skip-existing

`true` (default) reports a version that is already published as `exists` and goes on, so a publish job can be
re-run safely. `false` makes it a failure. A GitHub release asset with the same name but different content
fails either way. How each registry is checked:
[Versions that are already published](Publishing.md#versions-that-are-already-published).

### github-token

Token for GitHub Releases, and, when no other credential is set, for ghcr.io, npm on GitHub Packages and NuGet
on GitHub Packages. Default: the job's `GITHUB_TOKEN`. Give the job `contents: write` for releases and
`packages: write` for GitHub Packages and ghcr.io. Pass another token (a GitHub App token, say) only when the
job's own cannot write there, for example to a package that belongs to another repository.

### npm-registry

The npm registry, for example `https://npm.pkg.github.com` for GitHub Packages. Default:
`https://registry.npmjs.org/`. The token in `NODE_AUTH_TOKEN` or `NPM_TOKEN` is written for this registry only.
A package whose `publishConfig.registry` names another registry fails.

### npm-tag

The dist-tag for every npm package of the step. Default: `publishConfig.tag` of the package, else `next` for a
prerelease version and `latest` otherwise. Set it (`npm-tag: v1`) to publish a fix for an older major
without moving `latest`. See [npm dist-tags](Publishing.md#npm-dist-tags-and-staged-publishing).

### npm-stage

`true` publishes with `npm stage publish`: npmjs.com holds each version until a maintainer approves it, and the
result is `staged`. Needs npm 11.15.0 or newer, which the action installs for the step when the runner's npm
is older.

### pypi-url

Upload URL of the Python package index. Default: `https://upload.pypi.org/legacy/`. TestPyPI:
`https://test.pypi.org/legacy/`. Any index that takes `twine upload` works, for example a private one. Trusted
publishing works with every index that implements PyPI's OIDC API.

### nuget-source

The NuGet feed to push to. Default: `https://api.nuget.org/v3/index.json`. GitHub Packages:
`https://nuget.pkg.github.com/<OWNER>/index.json`. A path that is not a URL is a local folder feed, relative to
the workspace; it needs no credential.

### nuget-user

The nuget.org user (profile name, not email) that owns the trusted publishing policy. With it, and the job
having `id-token: write`, nuget.org is used without `NUGET_API_KEY`. See
[Trusted publishing](Publishing.md#trusted-publishing).

### rubygems-host

The gem server to push to. Default: `https://rubygems.org`.

### image-prefix

Registry and namespace the images are pushed under: `docker.io/acme`, `ghcr.io/acme`,
`123456789012.dkr.ecr.eu-west-1.amazonaws.com/team`. Default: `ghcr.io/<owner>`, the owner lowercased. Each
image is pushed as `<image-prefix>/<last part of its name>:<tag>`. See [images](Publishing.md#images).

### image-tags

Extra tags for every pushed image, comma separated, for example `latest` or `latest, stable`. The tags the
image was saved with are always pushed.

### chart-prefix

OCI registry and namespace for Helm charts, with or without `oci://`. Default: `ghcr.io/<owner>/charts`. A
chart ends up as `oci://<chart-prefix>/<name>:<version>`. See [helm](Publishing.md#helm).

### release-tag

Tag of the GitHub Release to upload to. Default: the pushed tag, on a tag build. Set it to publish from a
branch or a `workflow_dispatch` run. The tag must exist; the release is created when it does not. See
[GitHub Releases](Publishing.md#github-releases).

## Outputs

### Detection outputs

Set in `detect` and `build` mode.

| Output | Example | Description |
|---|---|---|
| `matrix` | `[{"id":"node:web","ecosystem":"node","path":"web","name":"web","runs-on":"ubuntu-latest"}]` | For `strategy.matrix.include`. Projects skipped by the config file are left out. |
| `projects` | see below | Every selected project, skipped ones included, with all the details. |
| `ecosystems` | `node,python` | Ecosystems of the projects that will be built. |
| `project-count` | `2` | Number of projects that will be built. |
| `version` | `1.2.3` | The resolved [version](#version), empty on branch builds. |

One entry of `projects`:

```json
{
  "id": "python:tools/cli",
  "ecosystem": "python",
  "label": "Python",
  "path": "tools/cli",
  "name": "acme-cli",
  "version": "0.9.1",
  "toolchain": { "python": "3.12", "uv": "latest" },
  "meta": { "frontend": "uv", "backend": "hatchling.build", "workspace": false, "hasTests": true },
  "skip": null,
  "runs-on": "ubuntu-latest",
  "supported-os": ["linux", "macos", "windows"]
}
```

`meta` holds what the detector found and differs per ecosystem; treat it as informative, not as a stable
interface.

### Build outputs

Set in `build` mode.

| Output | Example | Description |
|---|---|---|
| `artifacts` | `[{"project":"node:web","ecosystem":"node","file":"_packages/node/web-2.4.0.tgz","size":18233,"sha256":"…"}]` | Every package file. `file` is relative to the workspace. |
| `artifact-paths` | `/home/runner/work/repo/repo/_packages/node/web-2.4.0.tgz` | The same files as absolute paths, one per line. |
| `count` | `3` | Number of package files. |
| `output-dir` | `/home/runner/work/repo/repo/_packages` | Absolute path of the output folder (holds `SHA256SUMS`). |
| `artifact-name` | `packages-linux-x64` | Name of the uploaded artifact. Set even when nothing was uploaded. |
| `docker-images` | `acme:1.2.3` | Images built locally, one reference per line. |
| `failed` | `node:web,go:.` | Ids of the projects that failed, comma separated. Empty when all succeeded. |
| `cache-hit` | `true` | `true` when the [dependency cache](Toolchains-and-Runners.md#caching) was restored from its exact key, `false` when an older cache was restored instead, empty when no cache was found or nothing is cached. |

### Publish outputs

Set in `publish` mode.

| Output | Example | Description |
|---|---|---|
| `published` | `[{"target":"npm","file":"node/web-2.4.0.tgz","name":"web","version":"2.4.0","destination":"https://registry.npmjs.org/","status":"published","detail":"","url":"https://www.npmjs.com/package/web/v/2.4.0"}]` | One entry per file and target. `status` is `published`, `staged`, `exists`, `dry-run`, `skipped`, `failed` or `not-run`; see [Results](Publishing.md#results). |
| `release-url` | `https://github.com/acme/web/releases/tag/v2.4.0` | The GitHub release, when `github-release` ran. |

## Logs and the job summary

* **Log.** One collapsible group per project, named `📦 <id> — <ecosystem> (<name>@<version>)`, and in publish
  mode one per target, named `🚀 <registry> → <destination>`. Every command is printed as `$ command` before it
  runs, with its working directory when that is not the project's. JavaScript steps are printed as
  `▶ <phase>: <name>`. Errors and warnings are annotations, so they also show on the run page.
* **Summary.** A header table (runner OS/arch and hosting, trigger and ref, mode, tools found on `PATH`) and,
  in build mode, one row per project with its status (`success`, `failed`, `skipped`, `not-run`), the reason or
  error, the package files with sizes, and the time taken. In detect mode, a table of the detected projects. In
  publish mode, a table of every package with its destination and result.

## Environment variables

| Variable | Read or set | Effect |
|---|---|---|
| `PACKAGE_VERSION` | set for every build command | the resolved [version](#version), when there is one |
| `UPB_DEBUG` | read | prints stack traces of internal errors; `[debug]` lines when run locally |
| `UPB_JSON` | read | in `detect` mode, also prints the detection result as JSON on stdout |
| `RUNNER_TEMP` | read | where the private Python build environment, and in publish mode the `twine` environment and temporary credentials, are created |
| `NODE_AUTH_TOKEN`, `NPM_TOKEN`, `PYPI_TOKEN`, `PYPI_API_TOKEN`, `TWINE_USERNAME`, `TWINE_PASSWORD`, `NUGET_API_KEY`, `GEM_HOST_API_KEY`, `RUBYGEMS_API_KEY`, `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` | read in publish mode | registry credentials; see [Credentials](Publishing.md#credentials) |

Set `UPB_DEBUG: 1` in the step's `env:` to use it in a workflow.
