# Toolchains and runners

Which compiler and runtime versions a build gets, how the action installs them, and which runner each
project needs.

## How the plan is made

The detect step reads what every project asks for and turns it into a *toolchain plan*: one value per tool,
or nothing. In build mode a setup step runs for every tool that has a value; tools without one are taken from
the runner as they are.

1. Only projects that will build in this job count: the [selected](Inputs-and-Outputs.md#project) projects,
   minus skipped ones and minus those that cannot build on this runner's OS.
2. Each project names the versions it wants, from its own files (see [Ecosystems](Ecosystems.md)), or from
   [`toolchain`](Configuration.md#common-keys) in the configuration, which replaces what was detected.
3. The wishes of all projects are combined per tool, as the [table below](#toolchains) shows.
4. When no project names a version and the tool is already installed, the runner's own version is used and
   no setup step runs. When the tool is missing, its default is installed. Java and Go are always set up.

The plan is printed after the detection list:

```text
Toolchain setup plan: node-version=20  java-version=21  java-distribution=temurin  go-version=1.23  java-cache=maven  go-cache-dependency-path=cli/go.sum
```

With [`setup-toolchains: false`](Inputs-and-Outputs.md#setup-toolchains) the plan is still printed, but
nothing is installed. Each project then uses what is on `PATH`.

> Version files are searched from the project folder up to [`path`](Inputs-and-Outputs.md#path), not
> beyond. With `path: services/api`, an `.nvmrc` at the repository root is not seen.

In publish mode the plan comes from the package files instead, and covers only what the publish clients
need: Python for `twine`, a newer Node.js for npm trusted publishing, and .NET, Ruby or Helm when they are
missing. See [Clients and toolchains](Publishing.md#clients-and-toolchains).

## Toolchains

The **key** is the name used in the configuration's `toolchain` object.

| Key | Set up with | Asked for by | Several projects | Nothing named, tool missing |
|---|---|---|---|---|
| `node` | `actions/setup-node` v7.2.0 | node | highest version | `lts/*` |
| `python` | `actions/setup-python` v7.1.0 | python | first project's | `3.x` |
| `uv` | `astral-sh/setup-uv` v10.4.2 | python projects that use uv | — | installed when `uv` is missing |
| `java` | `actions/setup-java` v6.3.0 | maven, gradle, sbt | highest version | always set up: maven and gradle default to `21`, sbt to `17` |
| `java-distribution` | (with Java) | maven, gradle, sbt | first project's | `temurin` |
| `gradle` | `gradle/actions/setup-gradle` v6.5.0, `gradle-version: current` | gradle projects without a wrapper | — | installed when `gradle` is missing |
| `sbt` | `sbt/setup-sbt` v1.6.1 | sbt | — | installed when `sbt` is missing |
| `go` | `actions/setup-go` v7.1.0 | go | highest version | always set up: `stable` |
| `rust` | rustup (a shell step) | rust | first project's | `stable` |
| `dotnet` | `actions/setup-dotnet` v6.1.0 | dotnet | **all** of them, side by side | `10.0.x` |
| `ruby` | `ruby/setup-ruby` v1.349.0 | ruby | first project's | `ruby` (the latest stable CRuby) |
| `php` | `shivammathur/setup-php` 2.41.0, with Composer, no coverage | php | first project's | `latest` |
| `dart` | `dart-lang/setup-dart` v1.9.0, with its SDK cache | Dart projects | first project's | `stable` |
| `flutter` | `subosito/flutter-action` v2.24.0, with its SDK cache | Flutter projects | first project's | `stable` channel |
| `elixir`, `otp` | `erlef/setup-beam` v1.24.1 | elixir | first project's | Elixir `1.18`, OTP `27` (always set up together) |
| `helm` | `azure/setup-helm` v5.1.0 | helm | — | installed when `helm` is missing |

"Highest version" compares numbers, so `21` beats `17` and `1.23.4` beats `1.22`. An alias such as `lts/*`
or `stable` is only used when nobody named a number.

The Rust step installs rustup when the runner has none (with `--profile minimal --default-toolchain none`), then
runs `rustup toolchain install <toolchain> --profile minimal` and makes it the default. For Flutter, a channel
name (`stable`, `beta`, `master`, `main`) is passed as the channel; anything else is an exact version on the
`stable` channel.

**Not installed by the action:** Swift, CMake and CPack, compilers, Autotools, `make`, Docker or Podman,
`dpkg-buildpackage`, `rpmbuild`, GoReleaser and `tar`. They come from the runner. GitHub's Ubuntu images
have all of them except GoReleaser and `rpmbuild`; RPM specs are built in a container instead (see
[rpm](Ecosystems.md#rpm)). `nfpm` is installed with `go install` when it is missing.

### Pinning a version

Prefer the files your tools read anyway: `.nvmrc`, `.python-version`, `.java-version`, `global.json`,
`rust-toolchain.toml`, `go.mod`, `.ruby-version`, or one `.tool-versions` file (asdf, mise) for all of them:

```text
nodejs 22.11.0
python 3.12.7
java temurin-21.0.5+11.0.LTS
```

`.tool-versions` is read for `nodejs` (or `node`), `python`, `java`, `rust`, `ruby`, `php`, `dart`,
`flutter`, `elixir` and `erlang`. Go takes its version only from `go.mod` (`toolchain`, then `go`).

To force a version without touching the project, use the configuration file:

```json
{ "projects": { "node:web": { "toolchain": { "node": "22" } } } }
```

Setting a key to `null` drops what was detected: the runner's version is used, or the default when the tool
is missing.

## Several projects in one job

A single job has **one** version of each tool on `PATH`. When several projects in the same job ask for
different versions, the rule in the "Several projects" column decides, and the losers build with a version
they did not ask for. The detection log shows what each project wanted:

```text
  • node:apps/web                      Node.js (pnpm)             web@1.0.0  (node 22; runs-on ubuntu-latest)
  • node:tools/legacy                  Node.js (npm)              legacy@0.3.0  (node 18; runs-on ubuntu-latest)
```

Here both build with Node.js 22. When that is not acceptable, build the projects in separate jobs:

* the [monorepo fan-out](Workflow-Recipes.md#monorepo-detect-once-fan-out) gives every project its own job
  and therefore its own toolchain plan;
* or call the action twice in one job with different [`project`](Inputs-and-Outputs.md#project) values.
  Each call makes its own plan, so the second call can switch Node.js versions. Give each call its own
  [`output-dir`](Inputs-and-Outputs.md#output-dir) and [`artifact-name`](Inputs-and-Outputs.md#artifact-name):
  a call empties the output folder it starts with, and two uploads cannot share a name.

.NET is the exception: all SDKs that any project asks for are installed side by side, and each project
picks its own through `global.json` or its target framework.

## Runners

Every project has a `runs-on` value, shown in the detection log and in the
[`matrix`](Inputs-and-Outputs.md#detection-outputs) output:

| Project | Default `runs-on` |
|---|---|
| every ecosystem | `ubuntu-latest` |
| a .NET project that targets .NET Framework (`net48`, …) or a `-windows` framework | `windows-latest` |
| anything, with `runs-on` in the [configuration](Configuration.md#common-keys) | that label |

`runs-on` only matters to a matrix job that uses `runs-on: ${{ matrix.runs-on }}`. In a single job, every
project builds on the job's runner, as long as its ecosystem supports that OS:

| Ecosystem | Linux | macOS | Windows |
|---|:-:|:-:|:-:|
| node, python, maven, gradle, sbt, go, rust, dotnet, ruby, php, dart, elixir, cmake, helm | ✅ | ✅ | ✅ |
| swift, autotools, make, nfpm | ✅ | ✅ | — |
| docker, debian, rpm | ✅ | — | — |

A project whose ecosystem does not support the runner's OS is **skipped**, with the reason
`not buildable on windows — run it on 'ubuntu-latest'`. It does not fail the job and does not count in the
toolchain plan.

### GitHub-hosted runners

* **Linux** (`ubuntu-latest`, `ubuntu-24.04`) has every tool the action does not install itself, Docker and
  Swift included, so every ecosystem builds there. The Arm images (`ubuntu-24.04-arm`) come with fewer
  preinstalled tools.
* **macOS** (`macos-latest`) has Xcode and Swift, but no Docker. GitHub runs at most **5 macOS jobs at the
  same time** per account on the Free, Pro and Team plans (50 on Enterprise), shared by all repositories.
  Further macOS jobs wait in the queue, so keep macOS matrices small.
* **Windows** (`windows-latest`) builds the cross-platform ecosystems. Commands run through `cmd.exe` when they
  are `.cmd` or `.bat` shims, such as `npm`, `gradlew.bat` and `composer`.

The artifact name contains the OS and the architecture (`packages-linux-x64`, `packages-macos-arm64`), so jobs
on different runners never clash. See [`artifact-name`](Inputs-and-Outputs.md#artifact-name).

### Self-hosted runners and containers

On a runner that is already provisioned, set `setup-toolchains: false`. The action then checks before each
project that its tools are on `PATH` and fails the project with
`required tool not found on PATH: <tool> — keep 'setup-toolchains: true' or install it on the runner` when
one is missing. See [the recipe](Workflow-Recipes.md#self-hosted-runners).

Jobs with a `container:` work too. The setup actions need their usual prerequisites inside the container
(for example `curl`, `tar` and `git`); a container image that already has the toolchain needs no setup at all.
An RPM-based container (Fedora, RHEL, AlmaLinux) with `rpm-build` installed builds `.spec` files directly,
without starting another container.

## The builder's own Node.js

The action itself is a Node.js program and needs **Node.js 18 or newer**. Its first step checks the `node`
on `PATH`; when it is missing or older, it installs Node.js 22 with `actions/setup-node`. This is separate from
your projects' Node.js: a project that asks for Node.js 16 still gets it, in the toolchain step that follows.

## Caching

With [`cache: true`](Inputs-and-Outputs.md#cache) (the default), the dependencies that builds download are
kept between runs. Build output is not: every package is built again from the checkout.

| Tool | Folder | Pointed there with | Key files |
|---|---|---|---|
| npm | `$RUNNER_TEMP/upb-cache/npm` | `npm_config_cache` | `package.json`, `package-lock.json`, `npm-shrinkwrap.json` |
| pnpm | `$RUNNER_TEMP/upb-cache/pnpm` | `npm_config_store_dir` and `pnpm_config_store_dir` | `package.json`, `pnpm-lock.yaml` |
| Yarn 1 | `$RUNNER_TEMP/upb-cache/yarn` | `YARN_CACHE_FOLDER` | `package.json`, `yarn.lock` |
| Yarn 2+ | `$RUNNER_TEMP/upb-cache/yarn-berry` | `YARN_GLOBAL_FOLDER` | `package.json`, `yarn.lock` |
| Bun | `$RUNNER_TEMP/upb-cache/bun` | `BUN_INSTALL_CACHE_DIR` | `package.json`, `bun.lock`, `bun.lockb` |
| pip (also Poetry, PDM and Hatch projects, which build with `python -m build`) | `$RUNNER_TEMP/upb-cache/pip` | `PIP_CACHE_DIR` | `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements*.txt`, `poetry.lock`, `pdm.lock` |
| uv | `$RUNNER_TEMP/upb-cache/uv` | `UV_CACHE_DIR` | `pyproject.toml`, `uv.lock` |
| Cargo | `registry/index`, `registry/cache` and `git/db` in `CARGO_HOME` (`~/.cargo`) | nothing: cached where Cargo keeps them | `Cargo.toml`, `Cargo.lock` |
| NuGet | `$RUNNER_TEMP/upb-cache/nuget` | `NUGET_PACKAGES` | project and solution files, `packages.lock.json`, `Directory.Packages.props`, `Directory.Build.props`, `global.json` |
| Bundler | `$RUNNER_TEMP/upb-cache/bundler` | `BUNDLE_PATH` | `Gemfile`, `Gemfile.lock`, `gems.rb`, `gems.locked`, `*.gemspec` |
| Composer | `$RUNNER_TEMP/upb-cache/composer` | `COMPOSER_CACHE_DIR` | `composer.json`, `composer.lock` |
| pub (Dart and Flutter) | `$RUNNER_TEMP/upb-cache/pub` | `PUB_CACHE` | `pubspec.yaml`, `pubspec.lock` |
| Hex | `packages` in Hex's home (`HEX_HOME`, else `~/.hex`) | nothing: cached where Hex keeps them | `mix.exs`, `mix.lock` |
| Maven, Gradle, sbt | `actions/setup-java`'s | its `cache` input, for the first Maven, Gradle or sbt project, when Java is being set up | setup-java's |
| Go | `actions/setup-go`'s | its `cache` input, when a Go project has a `go.sum` | the `go.sum` files |

How the first thirteen work:

* **One cache per job**, for the tools of the projects that job builds. Its key is
  `upb-1-<os>-<arch>-<release>-<tools>-<hash>`. `<release>` is the system, such as `ubuntu24.04`, `darwin24`
  or `win26100`, because wheels pip builds and gems Bundler compiles depend on the system's libraries. The
  hash covers each project's id and the key files in its folder; lockfiles are also looked for in the folders
  above it, up to the workspace, such as the `pnpm-lock.yaml` at the root of a workspace. In the matrix
  pattern every job has a key of its own.
* **Restore**, before the build: `actions/cache/restore` looks for the exact key, then for the newest cache of
  the same tools on the same system.
* **Save**, after the build: when every project built, the exact key was not found, and the build downloaded
  something. uv's cache is pruned first with `uv cache prune --ci`, which keeps the wheels uv built from
  source and drops the ones it can download again.
* **The variables are set for the build commands only**, and each project gets those of its own tools. A
  folder you already set for a tool, with `env:` on the job, is the one cached. `env` in the
  [configuration file](Configuration.md) still wins over the cache's variables.
* **One cache per download**: `setup-node` runs with `package-manager-cache: false`, `setup-uv` with
  `enable-cache: false`, `flutter-action` with `pub-cache: false` and `setup-gradle` with
  `cache-disabled: true`. The SDK caches of `flutter-action` and `setup-dart` stay on: they hold the SDK,
  not the packages.
* **Not cached**: Yarn 2 and 3 projects that keep their packages in `.yarn/cache` (Yarn 4 uses the global
  folder unless `enableGlobalCache` is off), Swift packages, and the `deps/` and `_build/` folders of Elixir
  projects.
