# How it works

The internals, for when you need to predict what the action will do or want to change it. Everything below
refers to files in the [repository](https://github.com/RudraLabs-dev/universal-package-builder).

## The steps of the action

`action.yml` is a composite action. Its steps run in this order:

| Step | Runs when | What it does |
|---|---|---|
| Check Node.js for the builder | always | Looks for `node` 18 or newer on `PATH`. |
| Install Node.js for the builder | the check failed | Installs Node.js 22 with `actions/setup-node`. |
| Detect projects and environment | `mode: detect` or `build` | `node src/main.js detect`: scans, writes the [detection outputs](Inputs-and-Outputs.md#detection-outputs) and the toolchain plan. |
| Plan publishing | `mode: publish` | `node src/main.js publish-plan`: looks at the files in the output folder and plans the toolchains the publish clients need. |
| Set up … (one step per toolchain) | `mode: build` or `publish`, `setup-toolchains: true`, and the plan has a value for that tool | Runs the pinned setup action. See [Toolchains](Toolchains-and-Runners.md#toolchains). |
| Restore the dependency cache | `mode: build`, `cache: true`, and a project uses a cached package manager | `actions/cache/restore` with the folders and the key the detect step worked out. See [Caching](Toolchains-and-Runners.md#caching). |
| Build packages | `mode: build` | `node src/main.js build`: scans again, builds, collects, writes `SHA256SUMS`, the [build outputs](Inputs-and-Outputs.md#build-outputs) and the job summary. |
| Save the dependency cache | the exact key was not found, every project built, and the build downloaded something | `actions/cache/save`. |
| Publish packages | `mode: publish` | `node src/main.js publish`: checks the checksums and publishes; see [The publish pipeline](#the-publish-pipeline). |
| Upload packages | `mode: build`, `upload-artifacts: true`, the run was not cancelled, and at least one file was produced | `actions/upload-artifact` with the output folder. |

Three details follow from this layout:

* **Detection runs twice in build mode.** The first pass, before the setup steps, decides what to install.
  The second pass, inside the build step, sees the freshly installed tools. The first pass writes no job
  summary in build mode, so the summary shows only the build results.
* **Packages are uploaded even when a project failed.** The upload step runs unless the run was cancelled,
  so the packages of the projects that did build are kept. The job still fails.
* **Inputs reach the program as environment variables** (`INPUT_PATH`, `INPUT_RUN_TESTS`, …), the same way
  JavaScript actions get them. That is also how the [command line](Running-Locally.md) works.

## Source layout

```text
action.yml                 inputs, outputs and the composite steps
src/main.js                entry point: inputs, config file, detection, selection, outputs, summary
src/detect.js              the directory scan and the toolchain plan
src/build.js               runs the build plans and collects the packages
src/env.js                 probes the runner: OS, architecture, git context, tools on PATH
src/ecosystems/index.js    the list of ecosystems, in the order they are tried
src/ecosystems/*.js        one module per family: node, python, jvm, go, rust, dotnet, scripting, native, packaging
src/ecosystems/rpmbuild.sh the RPM build script, used in a container or on the runner
src/publish/index.js       publish mode: inputs, the checksum check, the targets in order, outputs, summary
src/publish/files.js       finds the package files, checks SHA256SUMS, reads names and versions from inside them
src/publish/targets.js     npm, PyPI, NuGet, RubyGems, images and Helm: one object per target
src/publish/github.js      GitHub Releases, through the REST API
src/publish/oidc.js        trusted publishing: GitHub's OIDC token, swapped for a registry token
src/publish/run.js         runs a client with a clean environment, masks and redacts secrets
src/util/                  small helpers: files, globs, TOML, versions, workflow commands, tar/gzip/zip readers
```

There are **no runtime dependencies**: no `node_modules`, no bundled `dist/`. The action runs straight from
its checkout, so the code you read is the code that runs.

## Probing the runner

`src/env.js` collects, without starting any process:

* the OS (`linux`, `macos`, `windows`) and the architecture (`x64`, `arm64`);
* whether the job runs on GitHub-hosted or self-hosted infrastructure (`RUNNER_ENVIRONMENT`);
* the event, ref, commit and repository, and the version from a tag (`v1.2.3` → `1.2.3`);
* whether the job runs as root;
* which of about 40 build tools are on `PATH`: package managers, compilers, `docker`, `podman`, `rpmbuild`, `sudo`, …

The tools on `PATH` are listed in the job summary. They decide, for example, whether Docker or Podman builds an
image, or whether a tool must be installed.

## Which directories are scanned

The scan is breadth-first, starting at [`path`](Inputs-and-Outputs.md#path), which is depth 0. It goes
[`max-depth`](Inputs-and-Outputs.md#max-depth) levels down (3 by default). A project at the deepest level is
found; its sub-folders are not entered.

These folders are never entered:

* hidden folders, whose name starts with `.` (`.git`, `.github`, `.venv`, …);
* dependency and output folders: `node_modules`, `bower_components`, `vendor`, `target`, `build`, `dist`,
  `out`, `bin`, `obj`, `venv`, `env`, `__pycache__`, `site-packages`, `coverage`, `Pods`, `deps`, `_build`,
  `tmp`, `temp`;
* the [output folder](Inputs-and-Outputs.md#output-dir);
* folders matched by [`exclude`](Inputs-and-Outputs.md#exclude) or the configuration's `exclude`. A pattern is
  matched against the folder's path relative to `path`, with and without a trailing `/`.

Sub-folders are visited in alphabetical order. In each folder, every ecosystem is tried in the order of
`src/ecosystems/index.js`:

1. `match` looks only at the file names in the folder, which is cheap (`names.has('pom.xml')`).
2. `detect` reads the files and returns a description of the project, or nothing when the files turn out not
   to be a project (a `pyproject.toml` that only configures linters, a `CMakeLists.txt` without `project()`).
3. A project that **claims** its folder (a Maven reactor, a Cargo or pnpm workspace, a solution) hides projects
   of the **same** ecosystem below it. Projects of other ecosystems below it are still found.
4. A **fallback** ecosystem (`make`) is skipped when a language ecosystem was already found in the same folder.
   **Passive** ecosystems (`docker`, `helm`, `debian`, `rpm`, `nfpm`) do not count for that rule.

When `detect` throws, the scan goes on, and the warning `<ecosystem>: detection failed in <folder>: <message>`
is printed.

Each project gets the id `<ecosystem>:<path>`, with `.` for `path` itself: `maven:services/api`, `node:.`.
The [configuration](Configuration.md#project-ids) and the [`project`](Inputs-and-Outputs.md#project) input
use these ids.

## The build pipeline

Projects build one after another, in the order they were found: by depth, then alphabetically, then in the
order of the ecosystem list within a folder. For each project:

1. **Decide whether to build.** A project with `skip` is reported as `skipped`. So is one whose ecosystem does
   not support this OS. After a failure with [`fail-fast`](Inputs-and-Outputs.md#fail-fast), the remaining
   projects are `not-run`.
2. **Check the tools.** Each ecosystem names the tools it needs; a group like `mvn` or `./mvnw` needs one of
   them. A missing tool fails the project before any command runs.
3. **Make the plan.** The ecosystem returns its phases, the globs of files to collect, and environment
   variables. The [configuration](Configuration.md#common-keys) then replaces phases, adds `env` and replaces
   `artifacts`. The [dependency cache](Toolchains-and-Runners.md#caching) adds the variables that point the
   project's package manager at its cached folder; `env` from the configuration wins over them.
4. **Run the phases:** `setup`, `install`, `build`, `test` (only with [`run-tests`](Inputs-and-Outputs.md#run-tests)),
   `package`.
5. **Collect the packages:** new files in `<output-dir>/<ecosystem>/`, plus the files matched by the
   globs, copied in.
6. **Write the SBOM** with [`sbom`](Inputs-and-Outputs.md#sbom), when the project produced a file or an image:
   `src/sbom.js` runs Syft on the project folder, or on the image, and writes the SBOM next to the packages.
   Then each file's size and SHA-256 are recorded.

Every project runs inside a collapsible log group, `📦 <id> — <label> (<name>@<version>)`. A failing project
is reported as an error annotation, and the next project starts.

When all projects are done, empty ecosystem folders are removed, `SHA256SUMS` is written, the outputs and the
summary are set, and the step exits with code 1 if any project failed.

## How a command runs

A step in a plan is one of:

| Form | Example | How it runs |
|---|---|---|
| an argument list | `['cargo', 'build', '--release']` | without a shell; the program is looked up on `PATH` |
| a string | `'make release VERSION=$PACKAGE_VERSION'` | in a shell: `sh` on Linux and macOS, `cmd.exe` on Windows |
| an object | `{ run, env, cwd, optional, name }` | `run` as above, with extra environment, another folder, or allowed to fail |
| a function | `{ name, fn: (b) => … }` | JavaScript, for steps that need logic (pack each workspace, find the binaries) |

Commands from the configuration file are strings, so they run in a shell.

* The working folder is the project folder, unless a step sets `cwd`.
* The environment is the job's, plus the ecosystem's variables, plus `env` from the configuration, plus the
  step's own. `PACKAGE_VERSION` is set whenever a [version](Inputs-and-Outputs.md#version) is known.
* A program name with a slash (`./mvnw`) is resolved against the project folder.
* On Windows, `.cmd` and `.bat` programs (`npm`, `gradlew.bat`, `composer`) are run through `cmd.exe`, with
  their arguments quoted, because Windows cannot start them directly.
* The command is printed before it runs (`$ cargo build --release`), and its output goes straight to the log.
* A failing command fails the project, with `command failed (exit code 2): <command>`. An optional one only
  prints a warning: `optional step failed`.

## How packages are collected

Most ecosystems write their packages straight into `<output-dir>/<ecosystem>/`: `npm pack
--pack-destination`, `uv build --out-dir`, `dotnet pack -o`. Everything new in that folder after the project
ran is its package.

Other tools write to their own folders (`target/`, `build/libs/`, `../*.deb`). For those, the ecosystem lists
globs, relative to the project folder, and the matching files are copied in. Globs support `*`, `?`, `**`,
`{a,b}`, a leading `!` to leave files out, and `../` to go above the project folder. They never descend into
`.git`, `node_modules` or the output folder. A glob can also be marked *fresh*: then only files changed while
this project built are taken. The Debian ecosystem uses that for `../*.deb`, so packages from older builds that
lie next to the source are not collected.

A copy never overwrites a file: when two projects produce `app.tar.gz`, the second one is stored as
`app-2.tar.gz`. `SHA256SUMS` lists every file as `<sha256>  <ecosystem>/<file>`, so `sha256sum -c SHA256SUMS`
checks them from inside the output folder.

## The output folder

The output folder (`_packages` by default) holds a marker file, `.package-builder-output`.

* At the start of a build, a folder **with** the marker is emptied: it was made by an earlier run.
* A folder **without** the marker that is not empty is left as it is, with the warning
  `output-dir … already exists and was not created by this action; existing files are kept`.
* The output folder may not be the workspace itself: that fails with `output-dir must not be the workspace root`.

That rule keeps the action from ever deleting files it did not create. The marker file starts with a dot, so
`upload-artifact` leaves it out of the artifact.

## Outputs and the job summary

Outputs are written to `$GITHUB_OUTPUT` in the multi-line form (`name<<delimiter`), with a random delimiter
per value, so JSON and lists of paths arrive unchanged. The detection outputs of the action come from the
detect step and the build outputs from the build step.

The job summary has a table of the runner (OS, architecture, hosting, event, ref, commit, tools on `PATH`)
and a table of results with one row per project: ecosystem, toolchain, result, packages with their sizes,
built images, and time. In detect mode it has a table of the detected projects instead.

## The publish pipeline

`src/publish/index.js` runs these stages; what they mean for users is on the [Publishing](Publishing.md) page.

1. **Guard.** Refuse a `pull_request*` event unless `dry-run` is on.
2. **Gather.** Walk the output folder (hidden files and `SHA256SUMS` aside), hash every file, and check each
   `SHA256SUMS` against the files of its folder. A mismatch stops here.
3. **Inspect.** Read each file's kind, name and version from inside it, with the dependency-free readers in
   `src/util/archive.js`: `package/package.json` or `<dir>/PKG-INFO` or `<chart>/Chart.yaml` in a `.tgz`, the
   `.nuspec` in a `.nupkg` (a zip), `metadata.gz` in a `.gem` (a tar), `manifest.json` or `index.json` in an
   image tarball. A `.tgz` is opened only when `npm`, `pypi` or `helm` is selected.
4. **Publish, target by target**, in a fixed order. Each target object has the same shape:

   | Member | Job |
   |---|---|
   | `wants(info)` | which files it takes |
   | `credential(ctx)` | which credential it will use, for the log |
   | `prepare(ctx)` | finds or installs the client, makes the temporary config, signs in (OIDC exchange, `docker login`) |
   | `publish(item, state, ctx)` | one file: look up what exists, upload, return a status |
   | `finish(state, ctx, results)` | after all files (GitHub Releases: `SHA256SUMS`, publish the draft) |
   | `cleanup(state)` | removes the temporary config |

5. **Report.** Set the `published` and `release-url` outputs and write the summary table, also when a stage
   failed half-way. The temporary folder in `RUNNER_TEMP` is removed.

Every client runs through `src/publish/run.js`, which starts it with a clean environment (no `INPUT_*`
variables, no credential variable but its own), in the temporary folder, and prints its output with every
secret replaced by `***`.

## Errors that stop the whole step

These fail the step before any project is built:

| Message | Cause |
|---|---|
| `mode must be 'detect', 'build' or 'publish'` | another value for `mode` |
| `path '…' does not exist` | `path` points at nothing |
| `config file … is not valid JSON` | the configuration file does not parse |
| `config file '…' not found` | `config` names a missing file (the default locations may be missing) |
| `unknown project id(s): …` | `project` names an id that was not detected; the message lists the detected ones |
| `output-dir must not be the workspace root` | `output-dir: .` |

In publish mode, these fail the step before anything is uploaded:

| Message | Cause |
|---|---|
| `publish-to is empty` | publish mode without targets |
| `unknown publish-to target(s): …` | a target that does not exist; the message lists the choices |
| `refusing to publish from a pull_request event` | a pull request run without `dry-run: true` |
| `output-dir '…' does not exist` | the artifact was not downloaded into `output-dir` |
| `the checksum check failed, so nothing was published` | a file does not match its `SHA256SUMS` line |
| `nothing to publish: …` | none of the targets has a file in `output-dir` |

Set the environment variable `UPB_DEBUG=1` to also print the stack trace of such an error.
