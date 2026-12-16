# Ecosystems

What the action recognises, which commands it runs for each kind of project, and what it collects. The
commands are the ones printed in the log; you can replace any phase in the [configuration](Configuration.md).

| Id | Detected by | OS | Packages |
|---|---|---|---|
| [`node`](#node) | `package.json` | Linux, macOS, Windows | `.tgz` per public package, or an app `.tar.gz` |
| [`python`](#python) | `pyproject.toml`, `setup.py`, `setup.cfg` | Linux, macOS, Windows | `.whl`, sdist `.tar.gz` |
| [`maven`](#maven) | `pom.xml` | Linux, macOS, Windows | `.jar`, `.war`, `.ear`, assemblies |
| [`gradle`](#gradle) | `build.gradle(.kts)`, `settings.gradle(.kts)` | Linux, macOS, Windows | jars, distributions, `.apk`, `.aab`, `.aar` |
| [`sbt`](#sbt) | `build.sbt` | Linux, macOS, Windows | `.jar` |
| [`go`](#go) | `go.mod` | Linux, macOS, Windows | binaries |
| [`rust`](#rust) | `Cargo.toml` | Linux, macOS, Windows | binaries, `.crate` |
| [`dotnet`](#dotnet) | `*.sln`, `*.slnx`, `*.csproj`, `*.fsproj`, `*.vbproj` | Linux, macOS, Windows | `.nupkg` |
| [`ruby`](#ruby) | `*.gemspec` | Linux, macOS, Windows | `.gem` |
| [`php`](#php) | `composer.json` | Linux, macOS, Windows | `.zip` |
| [`dart`](#dart) | `pubspec.yaml` | Linux, macOS, Windows | executables, Flutter bundles, `.apk`, `.aab` |
| [`elixir`](#elixir) | `mix.exs` | Linux, macOS, Windows | Hex `.tar`, release `.tar.gz` |
| [`swift`](#swift) | `Package.swift` | Linux, macOS | executables |
| [`cmake`](#cmake) | top-level `CMakeLists.txt` | Linux, macOS, Windows | CPack packages or an install tree `.tar.gz` |
| [`autotools`](#autotools) | `configure.ac`, `configure.in` | Linux, macOS | `make dist` tarball |
| [`make`](#make) | `Makefile`, `makefile`, `GNUmakefile` | Linux, macOS | `dist/` archives |
| [`docker`](#docker) | `Dockerfile`, `Containerfile` | Linux | local image, `.tar` with `docker-save` |
| [`helm`](#helm) | `Chart.yaml` | Linux, macOS, Windows | chart `.tgz` |
| [`debian`](#debian) | `debian/control` + `debian/rules` | Linux | `.deb` |
| [`rpm`](#rpm) | RPM `*.spec` | Linux | `.rpm`, `.src.rpm` |
| [`nfpm`](#nfpm) | `nfpm.yaml`, `nfpm.yml` | Linux, macOS | `.deb`, `.rpm`, `.apk` |

## Rules shared by all ecosystems

* **One directory, several projects.** A folder can hold several projects of different ecosystems, for
  example a `pom.xml` and a `Dockerfile`. They build in the order of the table above: language builds first,
  then `make`, then the packaging formats. A `Dockerfile` can therefore `COPY target/app.jar` that the Maven
  build of the same folder just produced.
* **Across directories,** projects build in scan order: shallower folders first, then alphabetically. A
  `Dockerfile` at the root builds *before* a Maven project in `service/`. Put the `Dockerfile` next to the
  project it packages, or build them in separate jobs.
* **Workspaces build from their root.** A project that *claims* its folder hides nested projects of the same
  ecosystem: a Maven reactor builds its modules, a Cargo workspace its members, a pnpm workspace its packages.
  Every ecosystem claims its folder except `go`, `docker`, `debian`, `rpm` and `nfpm`; `node` and `python`
  claim it only for a workspace, `dotnet` only for a solution. Nested projects of *other* ecosystems are
  still found.
* **`make` is a fallback.** A `Makefile` is only built when no language ecosystem was found in the same folder.
* **Packaging formats are additions.** `docker`, `helm`, `debian`, `rpm` and `nfpm` never stop a language
  build in the same folder from being detected.
* **Tests** run only with [`run-tests: true`](Inputs-and-Outputs.md#run-tests).
* **Missing tools** are checked before a project starts. When a tool cannot be found, the project fails with
  `required tool not found on PATH: …`, and nothing of it runs.
* **Toolchain versions** come from the sources listed per ecosystem, in that order. Version files such as
  `.nvmrc`, `.python-version`, `.java-version`, `global.json` and `.tool-versions` are searched from the project
  folder up to the scan root, and the nearest one wins; manifest fields (`engines`, `requires-python`, POM
  properties) come from the project itself. When nothing names a version, the tool already on the runner is used,
  and the default shown is only installed when the tool is missing. Java and Go are the exception: they are
  always set up, with the default when nothing names a version. How several projects share one job is in
  [Toolchains and runners](Toolchains-and-Runners.md).

---

### node

Node.js, JavaScript and TypeScript, with npm, pnpm, Yarn classic, Yarn Berry or Bun.

| | |
|---|---|
| Detected by | a `package.json` that is valid JSON |
| Name, version | `name`, `version` |
| Claims sub-projects | when it defines workspaces: `pnpm-workspace.yaml` `packages:`, or `workspaces` (array, or `{ "packages": [...] }`) |
| Node.js version | `.nvmrc` or `.node-version` → `.tool-versions` (`nodejs` or `node`) → `volta.node` → `engines.node` |
| Packages | `node/<name>-<version>.tgz` for every package that is not `private`; for a private app, a `.tar.gz` of its build output |

**Package manager.** The `packageManager` field (`pnpm@9.12.0`) decides first. Otherwise the nearest lockfile
up to the scan root: `pnpm-lock.yaml` → pnpm, `yarn.lock` → Yarn, `bun.lock` or `bun.lockb` → Bun,
`package-lock.json` or `npm-shrinkwrap.json` → npm. Otherwise `pnpm-workspace.yaml` → pnpm, `.yarnrc.yml` →
Yarn, else npm. Yarn is treated as Berry (2+) when a `.yarnrc.yml` exists up the tree or `packageManager` pins
Yarn 2 or newer.

Bun has to be on the runner already, for example from `oven-sh/setup-bun` in a step before the action:
Corepack provides only pnpm and Yarn.

`engines.node` gives a version only when it names one: `^20.10`, `20.x` or `20` give `20`; open ranges such as
`>=18` leave the runner's Node.js in place.

| Phase | Commands |
|---|---|
| setup | `corepack enable` when the package manager is not npm and either `packageManager` pins it or it is not installed (Corepack itself is installed with npm if missing) |
| install | `npm ci` · `pnpm install --frozen-lockfile` · `yarn install --frozen-lockfile` (Berry: `--immutable`) · `bun install --frozen-lockfile`. Without a lockfile next to `package.json`: `npm install`, or the same commands without the frozen flag. npm also gets `--no-audit --no-fund`. |
| build | `<pm> run build` when there is a `build` script. A workspace root without one runs the script in every package: `npm run build --workspaces --if-present`, `pnpm -r --if-present run build`, `yarn workspaces foreach -A -t run build` (Berry), `yarn workspaces run build` (classic, allowed to fail), `bun run --filter '*' build` |
| test | the same for the `test` script |
| package | `npm pack --pack-destination`, `pnpm pack --pack-destination`, `yarn pack --out` (classic: `--filename`), `bun pm pack --destination`, in every non-private package |

**Private applications.** When every package is private and the folder is not a workspace, the first of
`dist/`, `build/` or `out/` that exists is archived as `<name>-<version>.tar.gz` (the short commit SHA, or
`0.0.0`, without a version). Without such a folder the log says there is nothing to package.

Environment: `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, `COREPACK_ENABLE_STRICT=0`.

---

### python

Any PEP 517 project: setuptools, Hatchling, Poetry, PDM, Flit, maturin and others.

| | |
|---|---|
| Detected by | `pyproject.toml` with `[project]`, `[tool.poetry]` or `[build-system]`; `setup.py`; `setup.cfg` with `[metadata]` |
| Not a project | a `pyproject.toml` that only configures tools (ruff, black, mypy, …); Poetry projects with `package-mode = false` are reported as skipped |
| Name, version | `name` and `version` from `[project]` or `[tool.poetry]`; the `name` in `setup.cfg` |
| Claims sub-projects | a uv workspace root (`[tool.uv.workspace]`) |
| Python version | `.python-version` → `.tool-versions` `python` → `requires-python` (or Poetry's `python` dependency, or `python_requires`) |
| Packages | `python/*.whl` and the sdist `python/*.tar.gz` |

**Front end.** uv when a `uv.lock` exists up the tree or `[tool.uv]` is present; otherwise the project is
built with `python -m build`, whatever the backend.

**From a constraint to a version.** Only constraints that name a version are used: `==3.11` → `3.11`,
`~=3.10.2` → `3.10`, `>=3.9,<3.13` → `3.12`. Open ranges (`>=3.9`) keep the runner's Python, or `3.x` when there is none.

| Phase | uv projects | Other projects |
|---|---|---|
| test | `uv run --with pytest pytest` | `pip install -e . pytest`, then `python -m pytest` |
| package | `uv build --out-dir` (`--all-packages` for a workspace) | `python -m build --outdir` |

Tests run when the project has a `tests/` or `test/` folder or a `[tool.pytest]` section. Without uv, the build
tooling is installed into a private virtual environment in `$RUNNER_TEMP/upb-python-venv`, so it works on
"externally managed" system Pythons too.

---

### maven

| | |
|---|---|
| Detected by | `pom.xml` |
| Name, version | the project's own `artifactId` and `version` (not the parent's) |
| Claims sub-projects | yes: the reactor builds its modules |
| Java version | `.java-version` → `.sdkmanrc` (`java=21.0.5-tem`) → `.tool-versions` `java` → POM properties `maven.compiler.release`, `maven.compiler.target`, `maven.compiler.source`, `java.version`, `jdk.version`, `release` (a `${property}` value is followed once) → **21** |
| Java distribution | the vendor in `.sdkmanrc` (`21.0.5-tem`) or `.tool-versions` (`temurin-21.0.5`): `tem`/`temurin`, `zulu`, `amzn`/`corretto`, `librca`/`liberica`, `ms`/`microsoft`, `sapmchn`/`sapmachine`, `graal`/`graalce`, `oracle`, `dragonwell`; else Temurin |
| Packages | `**/target/*.{jar,war,ear,zip,tar.gz}`, without `original-*.jar`, `*-sources.jar`, `*-javadoc.jar`, `*-tests.jar` |

| Phase | Commands |
|---|---|
| setup | make `mvnw` executable, when the project has it |
| build | `./mvnw` or `mvn` with `-B -ntp -e package -DskipTests`; `verify` with tests |

The wrapper (`mvnw`, `mvnw.cmd` on Windows) is used when the project ships it.

---

### gradle

Gradle builds in Groovy or Kotlin DSL, including Android and Kotlin Multiplatform projects.

| | |
|---|---|
| Detected by | `build.gradle`, `build.gradle.kts`, `settings.gradle` or `settings.gradle.kts` |
| Name | `rootProject.name` in the settings file |
| Claims sub-projects | yes |
| Java version | `.java-version`, `.sdkmanrc`, `.tool-versions` → the highest of `JavaLanguageVersion.of(N)`, `jvmToolchain(N)`, `JavaVersion.VERSION_N`, `JvmTarget.JVM_N`, `sourceCompatibility`/`targetCompatibility`, `jvmTarget` in the build scripts and `libs.versions.toml` (up to three folders deep) → **21**, lowered to the newest JDK the wrapper's Gradle runs on |
| Packages | `build/libs/*.{jar,war,ear}` (without `*-plain.jar`), `build/distributions/*.{zip,tar,tar.gz,tgz}`, `build/outputs/apk/**/*.apk`, `build/outputs/bundle/**/*.aab`, `build/outputs/aar/*.aar`, in every module but `buildSrc` and `build-logic` |

The JDK cap follows Gradle's compatibility matrix: Gradle 9.1+ runs on 25, 8.5+ on 21, 7.3+ on 17, 7.0+ on 16,
6.7+ on 15, older on 11. It only applies when nothing pins Java.

| Phase | Commands |
|---|---|
| setup | make `gradlew` executable, when the project has it |
| build | `./gradlew` or `gradle` with `--no-daemon --console=plain assemble`; `build` with tests |

Without a wrapper, Gradle is installed with `gradle/actions/setup-gradle` (current release) unless it is on the runner.

---

### sbt

| | |
|---|---|
| Detected by | `build.sbt` |
| Name, version | `name := "…"`, `version := "…"` |
| Claims sub-projects | yes |
| Java version | `.java-version`, `.sdkmanrc`, `.tool-versions` → **17** |
| Packages | `target/scala-*/*.jar` (sbt 1) and `target/out/jvm/scala-*/*/*.jar` (sbt 2), without sources and javadoc jars and without `project/` |

| Phase | Commands |
|---|---|
| build | `sbt -batch compile package`; `sbt -batch test package` with tests |

sbt is installed with `sbt/setup-sbt` unless it is on the runner.

---

### go

| | |
|---|---|
| Detected by | `go.mod` |
| Name | the last element of the module path (`github.com/acme/tool/v2` → `tool`) |
| Claims sub-projects | no: every `go.mod` is its own module |
| Go version | `toolchain go1.23.4` → `go 1.23` → `stable` |
| Packages | one binary per `package main`, named after the last element of its import path; with [`go-targets`](Inputs-and-Outputs.md#go-targets), one per target, named `<binary>_<goos>_<goarch>[.exe]` (no suffix when the only target is the runner's own platform) |

| Phase | Commands |
|---|---|
| install | `go mod download` |
| build | for each `package main` found by `go list ./...`: `go build -trimpath -ldflags "-s -w -X main.version=<version>" -o <binary>` (`dev` without a version). A module without `package main` is compiled with `go build ./...` and ships nothing. |
| test | `go test ./...` |

**GoReleaser.** A project with `.goreleaser.yml` (or `.yaml`, with or without the dot) is built with
`goreleaser build --snapshot --clean` when `goreleaser` is installed and `go-targets` is not set; its `dist/`
is collected. The action does not install GoReleaser.

Cross-compiled targets other than the runner's platform are built with `CGO_ENABLED=0`.

---

### rust

| | |
|---|---|
| Detected by | `Cargo.toml` with `[package]` or `[workspace]` |
| Name, version | `[package]` `name`, `version` |
| Claims sub-projects | yes (workspace members) |
| Toolchain | `rust-toolchain.toml` `channel` → `rust-toolchain` (both in the project folder) → `.tool-versions` `rust` → `stable` |
| Packages | every `[[bin]]` target from `target/release`, and a `.crate` for every library that may be published |

| Phase | Commands |
|---|---|
| install | `cargo fetch` |
| build | `cargo build --release` (`--workspace` for a workspace) |
| test | `cargo test --release` |
| package | copy the binaries; `cargo package -p <crate> --no-verify --allow-dirty` for each publishable library |

`--locked` is added everywhere when a `Cargo.lock` exists. A library with `publish = false` gets no `.crate`.
Packaging a crate is best effort: a path dependency without a version cannot be packaged, which is logged as a
warning, not an error. Rust is set up with rustup (installed first when the runner has none), with the minimal
profile.

---

### dotnet

C#, F# and Visual Basic: solutions and projects.

| | |
|---|---|
| Detected by | `*.sln`, `*.slnx`, `*.csproj`, `*.fsproj`, `*.vbproj` |
| Entry point | the solution whose name starts with the folder's name, else the first solution, else the first project (alphabetically) |
| Claims sub-projects | when the entry point is a solution |
| SDK versions | `global.json` `sdk.version`, plus `X.Y.x` for every `netX.Y` / `netcoreappX.Y` target framework of the covered projects (a solution covers the projects up to five folders below it) |
| Runner | `windows-latest` when a project targets .NET Framework (`net48`, …) or a `-windows` framework |
| Packages | `dotnet/*.nupkg` (and `*.snupkg` when symbol packages are enabled) |

| Phase | Commands |
|---|---|
| install | `dotnet restore <entry>` |
| build | `dotnet build <entry> -c Release --no-restore` |
| test | `dotnet test <entry> -c Release --no-build` |
| package | `dotnet pack <entry> -c Release --no-build -o <out>`, plus `-p:PackageVersion=<version>` when there is a [version](Inputs-and-Outputs.md#version) |

All SDKs that are asked for are installed side by side. Environment: `DOTNET_CLI_TELEMETRY_OPTOUT=1`,
`DOTNET_NOLOGO=1`, `DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1`.

---

### ruby

| | |
|---|---|
| Detected by | `*.gemspec`. A folder with only a `Gemfile` is an application and is reported as skipped. |
| Name, version | `.name` and `.version` in the first gemspec |
| Ruby version | `.ruby-version` → `.tool-versions` `ruby` → `ruby "x.y"` in the `Gemfile` |
| Packages | `ruby/*.gem` |

| Phase | Commands |
|---|---|
| install | `bundle install`, when there is a `Gemfile` |
| test | `bundle exec rspec` when there is a `spec/` folder, else `bundle exec rake test` when there is a `Rakefile` |
| package | `gem build <file>.gemspec` for each gemspec |

---

### php

| | |
|---|---|
| Detected by | `composer.json` |
| Name, version | `name`, `version` |
| PHP version | `config.platform.php` → `.tool-versions` `php` → `require.php` when it is narrow (`8.2.*`, `~8.2.0`, `8.2`); `^8.1` or `>=8.1` keep the runner's PHP |
| Packages | `php/*.zip` |

| Phase | Libraries | `"type": "project"` |
|---|---|---|
| setup | `composer validate --no-check-publish --no-check-all` (allowed to fail) | same |
| install | nothing | `composer install --prefer-dist --no-progress --no-dev --optimize-autoloader` |
| test | `composer exec phpunit`, when `phpunit/phpunit` is in `require-dev` | same |
| package | `composer archive --format=zip`, with `vendor/` moved aside: libraries ship as source | `composer archive --format=zip`, including the production `vendor/` |

When tests run, `install` is `composer install --prefer-dist --no-progress` with the dev dependencies, and a
project runs the production install again before it is archived. PHP and Composer are installed with
`shivammathur/setup-php`. Environment: `COMPOSER_NO_INTERACTION=1`.

---

### dart

Dart packages and command-line tools, and Flutter apps.

| | |
|---|---|
| Detected by | `pubspec.yaml`; Flutter when it depends on `sdk: flutter` |
| Name, version | `name`, `version` |
| Claims sub-projects | yes (for `example/` apps) |
| Versions | Flutter: `.fvmrc` or `.fvm/fvm_config.json` in the project folder, `.tool-versions` `flutter` → `stable` channel. Dart: `.tool-versions` `dart` → `stable` |

| Phase | Commands |
|---|---|
| install | `dart pub get` / `flutter pub get` |
| test | `dart test` / `flutter test`, when there is a `test/` folder |

What is packaged depends on the kind of project:

* **Dart command-line tool** (files in `bin/`): `dart compile exe bin/<tool>.dart` for each, into `dart/<tool>`.
* **Flutter app** (`lib/main.dart`): `flutter build <target> --release` for each target, then each build is
  archived as `dart/<name>-<target>-<version>.tar.gz`; `.apk` and `.aab` files are collected as they are.
  Default targets: `apk`, `linux` and `web` on Linux, `macos` on macOS, `windows` on Windows, limited to
  platforms the app has a folder for (`android/`, `linux/`, `web/`, …). Choose others with
  [`flutterTargets`](Configuration.md#ecosystem-keys): `apk`, `appbundle`, `linux`, `macos`, `windows`, `web`.
  iOS builds are not supported (they need signing).
* **Library**: `pub publish --dry-run` checks it (allowed to fail), unless `publish_to: none`. Nothing is packaged.

---

### elixir

| | |
|---|---|
| Detected by | `mix.exs` |
| Name, version | `app: :name`, `version: "…"` |
| Versions | `.tool-versions` `elixir` (`1.17.3-otp-27`) and `erlang` → Elixir **1.18**, OTP **27** |
| Packages | `elixir/<name>-<version>.tar` (Hex package) when `mix.exs` has `package:`; `elixir/<name>-<version>-<os>-<arch>.tar.gz` when it has `releases:` |

| Phase | Commands |
|---|---|
| setup | `mix local.hex --force --if-missing`; `mix local.rebar --force --if-missing` (allowed to fail) |
| install | `mix deps.get` |
| build | `MIX_ENV=prod mix compile` |
| test | `MIX_ENV=test mix test`, when there is a `test/` folder |
| package | `mix hex.build --output …`; `MIX_ENV=prod mix release --overwrite`, archived |

Erlang/OTP and Elixir are installed together with `erlef/setup-beam`.

---

### swift

| | |
|---|---|
| Detected by | `Package.swift` |
| Toolchain | the runner's Swift (Xcode on macOS, the preinstalled toolchain on Ubuntu). The action does not install Swift. |
| Packages | every executable product |

| Phase | Commands |
|---|---|
| install | `swift package resolve` |
| build | `swift build -c release` |
| test | `swift test`, when there is a `Tests/` folder |
| package | the executable products listed by `swift package describe --type json`, copied from `swift build -c release --show-bin-path` |

---

### cmake

C and C++ projects built with CMake.

| | |
|---|---|
| Detected by | a `CMakeLists.txt` with a `project(…)` call (sub-directory lists have none) |
| Name, version | `project(<name> VERSION <x.y.z>)` |
| Claims sub-projects | yes |
| Toolchain | the runner's CMake and compilers |

| Phase | Commands |
|---|---|
| install | `cmake -S . -B .upb-cmake -DCMAKE_BUILD_TYPE=Release` |
| build | `cmake --build .upb-cmake --config Release --parallel <cores>` |
| test | `ctest --test-dir .upb-cmake -C Release --output-on-failure`, when the project calls `enable_testing()` or includes `CTest` |
| package | with `include(CPack)`: `cpack -C Release`, collecting `.tar.gz`, `.tgz`, `.tar.xz`, `.tar.bz2`, `.tar.zst`, `.zip`, `.7z`, `.deb`, `.rpm`, `.sh`, `.dmg`, `.pkg`, `.msi`. Otherwise, with `install()` rules: `cmake --install` into a staging folder, archived as `<name>-<version>-<os>-<arch>.tar.gz`. Otherwise nothing. |

---

### autotools

| | |
|---|---|
| Detected by | `configure.ac` or `configure.in` |
| Name, version | `AC_INIT([name], [version])` |
| Packages | `autotools/*.tar.{gz,xz,bz2,zst}` from `make dist` |

| Phase | Commands |
|---|---|
| setup | `autoreconf -fi`, unless a `configure` script is committed |
| install | `sh ./configure` |
| build | `make -j<cores>` |
| test | `make check` |
| package | `make dist` |

---

### make

A plain `Makefile`, used only when no language ecosystem was found in the same folder.

| | |
|---|---|
| Detected by | `GNUmakefile`, `makefile` or `Makefile` (in that order) |
| Name | the folder name |
| Claims sub-projects | yes: Makefiles in sub-folders are taken as part of the same build |
| Packages | `dist/**/*.{tar.gz,tgz,tar.xz,zip,deb,rpm,apk,whl,jar,gem,nupkg}` and `*.{tar.gz,tgz,tar.xz}` in the folder |

| Phase | Commands |
|---|---|
| build | `make build` if that target exists, else `make all`, else `make` |
| test | `make test`, else `make check` |
| package | `make package`, else `make dist`, else `make pkg` |

Targets are read from the Makefile's `target:` lines, so generated or included targets are not seen.

---

### docker

Container images from a `Dockerfile` or `Containerfile`.

| | |
|---|---|
| Image name | the repository name for a root `Dockerfile`; `<repository>-<folder-path>` (with `/` turned into `-`) for others; lower case |
| Image tag | the [version](Inputs-and-Outputs.md#version), else the short commit SHA, else `local` |
| Engine | Docker, or Podman when Docker is not installed |
| Packages | none by default; `docker/<image>-<tag>.tar` with [`docker-save`](Inputs-and-Outputs.md#docker-save) |

| Phase | Commands |
|---|---|
| setup | checks that the engine's daemon answers, and fails early with a clear message when it does not |
| build | `docker build -f <file> -t <image>:<tag> --label … .` with BuildKit |
| package | `docker save -o …`, with `docker-save: true` |

Labels: `org.opencontainers.image.title`, `.revision` (commit), `.source` (repository URL), `.version`. The
image references are in the [`docker-images`](Inputs-and-Outputs.md#build-outputs) output. Images are not pushed;
see [the recipe](Workflow-Recipes.md#push-container-images-to-github-container-registry).

---

### helm

| | |
|---|---|
| Detected by | `Chart.yaml` |
| Name, version | `name`, `version` |
| Claims sub-projects | yes (charts in `charts/`) |
| Packages | `helm/<name>-<version>.tgz` |

| Phase | Commands |
|---|---|
| setup | `helm dependency build`, when the chart has `dependencies:` |
| build | `helm lint .` |
| package | `helm package . -d <out>`, with `--version <version>` when there is a [version](Inputs-and-Outputs.md#version) |

Helm is installed with `azure/setup-helm` unless it is on the runner.

---

### debian

Debian source packages.

| | |
|---|---|
| Detected by | `debian/control` and `debian/rules` (the folder that contains `debian/`) |
| Name, version | `Source:` in `debian/control`; the first entry of `debian/changelog` |
| Packages | the `.deb`, `.udeb` and `.ddeb` files `dpkg-buildpackage` writes next to the source folder during this build |

| Phase | Commands |
|---|---|
| setup | `apt-get update` and `apt-get build-dep -y <folder>` (both allowed to fail, through `sudo -E` when the job is not root), when apt is available and the job is root or has `sudo` |
| build | `dpkg-buildpackage -us -uc -b` (unsigned, binary only) |

Environment: `DEBIAN_FRONTEND=noninteractive`. `dpkg-buildpackage` (from `dpkg-dev`) has to be on the runner; it
is on GitHub's Ubuntu runners.

---

### rpm

RPM packages from `.spec` files.

| | |
|---|---|
| Detected by | a `.spec` file with `Name:` and `Version:` tags and a build section (`%description`, `%prep`, `%build`, `%install` or `%files`). Other `.spec` files, such as PyInstaller's, are ignored. Every RPM spec in the folder is built. |
| Name, version | `Name:`, `Version:` of the first spec (left empty when they use macros) |
| Packages | `rpm/*.rpm`: the binary RPMs and the source RPM |

**Where it builds.** By default in a `fedora:latest` container, so the spec gets the distribution it was
written for. Set [`image`](Configuration.md#ecosystem-keys) to build for another one (`almalinux:9`,
`rockylinux/rockylinux:9`); an image always means a container. The build runs on the runner itself instead when
the runner is RPM-based (it has `rpmbuild` and `dnf` or `yum`, as in a self-hosted Fedora or RHEL runner or a
`container:` job), or when it has `rpmbuild` but no container engine; in that last case the `BuildRequires`
check is skipped.

**What happens.**

1. In the container (or on the RPM-based runner), `rpm-build` is installed if needed, and the spec's
   `BuildRequires` with `dnf builddep` (or `yum-builddep`) when they are not all there yet.
2. Each `Source` and `Patch` is taken from next to the spec when a file of that name is there.
3. Otherwise the first `Source`, when it is a tarball (`.tar`, `.tar.gz`, `.tgz`, `.tar.xz`, …), is made from the
   checked-out sources: a tarball of the source folder that unpacks to the directory `%setup` or `%autosetup`
   expects (`%{name}-%{version}`, or the one given with `-n`). You build the commit, not a release download.
   Version control folders and the [output folder](Inputs-and-Outputs.md#output-dir) are left out.
4. Any other source that is a URL is downloaded. A source that is neither next to the spec nor a URL fails the build.
5. `rpmbuild -ba` builds the binary and source RPMs, running `%check` only with `run-tests: true`.

**Source folder.** The spec's own folder, except when the spec sits in a folder that usually holds packaging
files only (`rpm`, `rpms`, `packaging`, `redhat`, `fedora`, `centos`, `rhel`, `dist`, `contrib`, `pkg`, `spec`,
`specs`): then the folder above it, as many levels as needed, but never above the scan root. A spec in
`packaging/rpm/` is built from the repository root. Set [`source-dir`](Configuration.md#ecosystem-keys) to choose.

**Options.** `defines` passes macros (`{ "with_docs": "0" }` → `--define "with_docs 0"`), and
`download-sources: true` downloads a remote `Source0` instead of making it. The same build script runs in the
container and on the runner:
[`src/ecosystems/rpmbuild.sh`](https://github.com/RudraLabs-dev/universal-package-builder/blob/main/src/ecosystems/rpmbuild.sh).

---

### nfpm

Linux packages described in an [nFPM](https://nfpm.goreleaser.com/) file.

| | |
|---|---|
| Detected by | `nfpm.yaml` or `nfpm.yml` |
| Name, version | `name`, `version` (left empty when it is a variable) |
| Packages | one package per packager: `.deb`, `.rpm`, `.apk` by default |

| Phase | Commands |
|---|---|
| setup | `go install github.com/goreleaser/nfpm/v2/cmd/nfpm@latest`, when `nfpm` is not installed (needs Go) |
| package | `nfpm package --config <file> --packager <p> --target <out>/` for each packager |

`VERSION` is set to the [version](Inputs-and-Outputs.md#version), or the file's own version, or `0.0.0`, unless
the job already sets it; write `version: ${VERSION}` in the file to use it. Choose packagers with
[`packagers`](Configuration.md#ecosystem-keys).
