# Inputs and outputs

Every input is a string, as in all GitHub Actions. Lists take commas or new lines. Booleans accept `true`,
`yes`, `1` or `on`; anything else is false. An empty value means "use the default".

## Inputs

| Input | Default | Used in mode | Summary |
|---|---|---|---|
| [`mode`](#mode) | `build` | both | `build` or `detect` |
| [`path`](#path) | `.` | both | directory to scan |
| [`project`](#project) | | both | only these project ids |
| [`ecosystems`](#ecosystems) | `auto` | both | only these ecosystems |
| [`exclude`](#exclude) | | both | directory globs to skip |
| [`max-depth`](#max-depth) | `3` | both | how deep to scan |
| [`run-tests`](#run-tests) | `false` | build | run each project's tests |
| [`setup-toolchains`](#setup-toolchains) | `true` | build | install the toolchains the projects ask for |
| [`cache`](#cache) | `true` | build | Maven, Gradle, sbt and Go dependency caches |
| [`output-dir`](#output-dir) | `_packages` | both | where packages are collected |
| [`upload-artifacts`](#upload-artifacts) | `true` | build | upload the packages as a workflow artifact |
| [`artifact-name`](#artifact-name) | `packages-<os>-<arch>[-<id>]` | build | artifact name |
| [`retention-days`](#retention-days) | repository default | build | artifact retention |
| [`fail-fast`](#fail-fast) | `true` | build | stop at the first failing project |
| [`version`](#version) | the tag, on tag builds | both | version stamped into packages |
| [`go-targets`](#go-targets) | the runner's platform | build | Go cross-compilation targets |
| [`docker-save`](#docker-save) | `false` | build | also save images as `.tar` files |
| [`config`](#config) | `.github/package-builder.json` | both | per-project configuration file |

### mode

* `build` (default): detect, set up the toolchains, build every selected project, collect and upload the packages.
* `detect`: scan only. Sets the [detection outputs](#detection-outputs), writes a summary table of the projects,
  and stops. No toolchain is installed and nothing is built, so the step takes a few seconds. Use it to feed a
  [matrix](Workflow-Recipes.md#monorepo-detect-once-fan-out).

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
asks for. `false` runs none of them: every tool must already be on `PATH`, which is what you want on a
provisioned self-hosted runner. A missing tool then fails its project with
`required tool not found on PATH: <tool>`.

### cache

`true` (default) turns on the dependency caches that are safe without extra configuration:

* `actions/setup-java` caching for the first Maven, Gradle or sbt project, when Java is being set up;
* `actions/setup-go` caching, keyed on the `go.sum` files of the Go projects.

Node.js and Python dependencies are not cached by the action. See
[Cache npm and pip downloads](Workflow-Recipes.md#cache-npm-and-pip-downloads).

### output-dir

Where packages are collected, relative to the workspace: `<output-dir>/<ecosystem>/<file>`, plus a
`SHA256SUMS` file. Rules that keep your files safe:

* It must not be the workspace root.
* The action marks folders it creates with a `.package-builder-output` file. Only a folder with that marker is
  emptied at the start of a build. An existing folder without it is kept as it is, with a warning.
* It is never scanned for projects.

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

### config

Path of the JSON [configuration file](Configuration.md), relative to the workspace. Default: the first that
exists of `<path>/.github/package-builder.json` and `<path>/package-builder.json`. A file given here that does
not exist, or any config file that is not valid JSON, fails the step.

## Outputs

### Detection outputs

Set in both modes.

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

## Logs and the job summary

* **Log.** One collapsible group per project, named `📦 <id> — <ecosystem> (<name>@<version>)`. Every command is
  printed as `$ command` before it runs, with its working directory when that is not the project's. JavaScript
  steps are printed as `▶ <phase>: <name>`. Errors and warnings are annotations, so they also show on the run page.
* **Summary.** A header table (runner OS/arch and hosting, trigger and ref, mode, tools found on `PATH`) and,
  in build mode, one row per project with its status (`success`, `failed`, `skipped`, `not-run`), the reason or
  error, the package files with sizes, and the time taken. In detect mode, a table of the detected projects.

## Environment variables

| Variable | Read or set | Effect |
|---|---|---|
| `PACKAGE_VERSION` | set for every build command | the resolved [version](#version), when there is one |
| `UPB_DEBUG` | read | prints stack traces of internal errors; `[debug]` lines when run locally |
| `UPB_JSON` | read | in `detect` mode, also prints the detection result as JSON on stdout |
| `RUNNER_TEMP` | read | where the private Python build environment is created |

Set `UPB_DEBUG: 1` in the step's `env:` to use it in a workflow.
