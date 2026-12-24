# 📦 Universal Package Builder

A GitHub Action that **reads your repository and its runner**, works out which ecosystems live in it,
installs the toolchain versions those projects ask for, and builds **distributable packages** for all of them:
npm tarballs, wheels, jars, crates, NuGet packages, gems, deb/rpm/apk, Helm charts, container images and more.

```yaml
- uses: actions/checkout@v7
- uses: RudraLabs-dev/universal-package-builder@v1
```

That is the whole workflow for most repositories. Packages land in `_packages/<ecosystem>/` with a
`SHA256SUMS` file, are uploaded as a workflow artifact, and a summary table is written to the job page.

In a second job, **`mode: publish`** sends them on: to npm, PyPI, NuGet, RubyGems, container registries,
OCI registries for Helm charts and GitHub Releases, with trusted publishing (OIDC) where the registry offers it.

📖 **The [wiki](https://github.com/RudraLabs-dev/universal-package-builder/wiki) is the full manual:**
[getting started](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Getting-Started),
[workflow recipes](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Workflow-Recipes),
the exact commands [per ecosystem](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Ecosystems),
[toolchains and runners](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Toolchains-and-Runners),
[publishing](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Publishing),
[security](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Security) and
[troubleshooting](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Troubleshooting).

---

## What "understands the environment" means

| Signal | What the action does with it |
|---|---|
| **Manifests** (`package.json`, `pyproject.toml`, `pom.xml`, `go.mod`, `Cargo.toml`, `*.csproj`, …) | Detects each project and its ecosystem, up to `max-depth` levels deep |
| **Lockfiles / `packageManager`** | Picks npm / pnpm / yarn classic / yarn berry / bun, uv / poetry / pip; enables Corepack for exact PM pins |
| **Workspaces & multi-module builds** | npm/pnpm/yarn workspaces, uv workspaces, Maven reactors, Gradle multi-project, Cargo workspaces, `.sln` files and Helm sub-charts are built once, from their root |
| **Version files** | `.nvmrc`, `.node-version`, `engines.node`, `volta`, `.python-version`, `requires-python`, `.java-version`, `.sdkmanrc`, `maven.compiler.release`, `jvmToolchain(N)`, `go.mod` `go`/`toolchain`, `rust-toolchain.toml`, `global.json`, `TargetFramework(s)`, `.ruby-version`, `composer.json` `config.platform.php`, `.fvmrc`, `.tool-versions` (asdf/mise) |
| **Compatibility rules** | Caps the JDK to what the project's Gradle wrapper can run on; routes `net48`/`-windows` .NET projects to `windows-latest`; containers to Linux |
| **Runner probe** | OS, arch, hosted vs self-hosted, and which tools are already on `PATH`. A tool that is present and not pinned is **not** reinstalled; a missing tool fails fast with a clear message |
| **Wrappers** | Uses `mvnw` / `gradlew` (and `.cmd`/`.bat` on Windows) when the repo ships them |
| **Git context** | On a tag build `v1.2.3` the version `1.2.3` is stamped into Docker tags, Helm charts, nFPM packages, NuGet and Go `-X main.version` |

## Supported ecosystems

| id | Detected by | Build | Packages produced |
|---|---|---|---|
| `node` | `package.json` | install (frozen lockfile) → `build` script | `npm/pnpm/yarn/bun pack` → `.tgz` per public package; private apps → `dist/`·`build/`·`out/` as `.tar.gz` |
| `python` | `pyproject.toml`, `setup.py`, `setup.cfg` | PEP 517 (`uv build` or `python -m build` in an isolated venv) | sdist `.tar.gz` + wheel `.whl` |
| `maven` | `pom.xml` | `mvn -B package` (`verify` with tests) | `.jar` / `.war` / `.ear` |
| `gradle` | `build.gradle(.kts)`, `settings.gradle(.kts)` | `gradle assemble` (`build` with tests) | jars, distributions, Android `.apk` / `.aab` / `.aar` |
| `sbt` | `build.sbt` | `sbt package` (`sbt test` first with tests) | `.jar` (Scala 2/3, sbt 1 and 2 layouts) |
| `go` | `go.mod` | `go build` of every `package main` (+ optional cross-compile), or GoReleaser if configured and installed | binaries |
| `rust` | `Cargo.toml` | `cargo build --release` | binaries + `.crate` for publishable libraries |
| `dotnet` | `*.sln(x)`, `*.csproj`, `*.fsproj`, `*.vbproj` | restore → build → `dotnet pack` | `.nupkg` |
| `ruby` | `*.gemspec` | `gem build` | `.gem` |
| `php` | `composer.json` | `composer archive` (libraries: source only; `type: project`: with prod deps) | `.zip` |
| `dart` | `pubspec.yaml` | Dart CLIs: `dart compile exe`; Flutter apps: `flutter build apk/linux/web/macos/windows` | executables, `.apk`, `.tar.gz` bundles |
| `elixir` | `mix.exs` | `mix deps.get` → `mix compile` → `mix hex.build` / `mix release` | Hex `.tar`, `mix release` archive |
| `swift` | `Package.swift` | `swift build -c release` | executables |
| `cmake` | top-level `CMakeLists.txt` | configure → build → CPack (or `cmake --install` + tarball) | `.tar.gz`, `.zip`, `.deb`, `.rpm`, `.dmg`, `.msi`, … |
| `autotools` | `configure.ac` | `autoreconf` → `configure` → `make` → `make dist` | source tarball |
| `make` | `Makefile` (only when nothing else owns the folder) | `make [build]` → `make package\|dist` | `dist/*` archives |
| `docker` | `Dockerfile`, `Containerfile` | `docker build` with OCI labels | local image (+ `.tar` with `docker-save`) |
| `helm` | `Chart.yaml` | `helm dependency build` → `helm lint` | `helm package` `.tgz` |
| `debian` | `debian/control` + `debian/rules` | `apt-get build-dep` → `dpkg-buildpackage -b` | `.deb` |
| `rpm` | `*.spec` (RPM specs only, not PyInstaller) | `rpmbuild -ba` in a Fedora container, or on the runner if it is RPM-based; `BuildRequires` via `dnf builddep` | `.rpm` + `.src.rpm` |
| `nfpm` | `nfpm.yaml` | nFPM (installed on demand) | `.deb`, `.rpm`, `.apk` (+ `archlinux` via config) |

Every row is built end to end on real GitHub-hosted runners in this repository's CI on each change
(see [Development](#development)). If a project of yours is detected but does not build, please
[open an issue](https://github.com/RudraLabs-dev/universal-package-builder/issues) with the project layout and the step log.

Within one directory, language builds run before Docker / Helm / Debian / RPM / nFPM packaging, so a `Dockerfile`
can `COPY target/app.jar` that the Maven build just produced.

Adding another ecosystem is one small module. See [Extending](#extending).

## Usage

### 1. One job, whole repository

```yaml
jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          run-tests: true
```

### 2. Monorepo / polyglot: detect once, fan out

The `detect` mode emits a ready-made matrix, including the runner each project needs.

```yaml
jobs:
  detect:
    runs-on: ubuntu-latest
    outputs:
      matrix: ${{ steps.scan.outputs.matrix }}
    steps:
      - uses: actions/checkout@v7
      - id: scan
        uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: detect

  build:
    needs: detect
    if: needs.detect.outputs.matrix != '[]'
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.detect.outputs.matrix) }}
    runs-on: ${{ matrix.runs-on }}
    steps:
      - uses: actions/checkout@v7
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          project: ${{ matrix.id }}
```

### 3. Release with SLSA provenance

See [`examples/release.yml`](examples/release.yml): a read-only build job (tag version, cross-compiled
Go binaries), then a release job that downloads the packages, runs `actions/attest-build-provenance` over
`SHA256SUMS` and uploads them to a GitHub Release with publish mode. The release job never runs the
repository's code.

### 4. Publish to registries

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

  publish:
    needs: build
    runs-on: ubuntu-latest
    environment: release
    permissions:
      contents: write   # GitHub Release
      id-token: write   # trusted publishing: no stored tokens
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

Every `SHA256SUMS` is checked before the first upload, versions that are already published are skipped (so a
failed job can be re-run), each client sees only its own credential, and pull requests can only do a
`dry-run`. Targets, credentials, trusted publishing and dist-tags are explained on the
[Publishing](https://github.com/RudraLabs-dev/universal-package-builder/wiki/Publishing) page;
[`examples/publish.yml`](examples/publish.yml) adds images, charts and provenance.

| `publish-to` | Files | Client | Credential |
|---|---|---|---|
| `npm` | npm tarballs | `npm publish` | `NODE_AUTH_TOKEN` / `NPM_TOKEN`, or trusted publishing |
| `pypi` | wheels, sdists | `twine upload` | `PYPI_TOKEN`, or trusted publishing |
| `nuget` | `.nupkg` | `dotnet nuget push` | `NUGET_API_KEY`, `GITHUB_TOKEN` for GitHub Packages, or trusted publishing |
| `rubygems` | `.gem` | `gem push` | `GEM_HOST_API_KEY`, or trusted publishing |
| `images` | `docker save` tarballs | `docker` / `podman` | `GITHUB_TOKEN` for ghcr.io, or `REGISTRY_USERNAME` + `REGISTRY_PASSWORD` |
| `helm` | chart `.tgz` | `helm push` (OCI) | as for `images` |
| `github-release` | every file but image tarballs | REST API | `GITHUB_TOKEN` |

## Versions

Every release has an exact tag (`v1.4.2`) and moves a floating major tag (`v1`) to the newest
`v1.x.y`. Pick how much change you want to take automatically:

| You write | You get | When to use |
|---|---|---|
| `@v1` | the newest `v1.x.y`: fixes and new features, never a breaking change | most workflows |
| `@v1.4.2` | exactly that release | when you upgrade by hand |
| `@<full commit sha> # v1.4.2` | exactly that commit, even if a tag were moved | strict supply-chain policies; Dependabot and Renovate keep the comment in step |

When `v2` comes out, `@v1` keeps working and keeps pointing at the newest `v1.x.y`; move to `@v2`
when you are ready, using its release notes. Old majors are fixed on their own `releases/vN` branch,
so a `v1` fix never brings `v2` changes with it.

A new major is cut only for a breaking change: an input or output removed or renamed, a default that
changes what gets built or uploaded, a different artifact layout, or a higher minimum runner or Node.js.
Everything else ships as a minor (new ecosystems, new inputs) or a patch (fixes).

To get update PRs for the pinned version, add `github-actions` to `.github/dependabot.yml`.

## Security

This action builds your code, which means it **runs your repository's own build and test scripts**:
npm scripts, Makefiles, Gradle and Maven plugins, `setup.py`, Cargo build scripts and so on. Treat it
like any other step that executes the checked-out code:

* Do not run it on untrusted code with secrets or write permissions, for example on
  `pull_request_target` or `workflow_run` with a checkout of the pull request's head. Plain
  `pull_request` from forks is fine: GitHub gives those runs a read-only token and no secrets.
* Give the job only the permissions it needs (`contents: read` for building, as in the examples).
* Build in one job and publish or sign in a later job that only downloads the artifacts, so the
  publishing credentials never meet the build scripts. [`examples/release.yml`](examples/release.yml) does this.
  Publish mode is made for that job: it runs none of the repository's code, refuses to publish from pull
  requests, and gives each registry client only its own credential.
* Pin the action to `@v1`, an exact `@v1.x.y`, or a full commit SHA (see [Versions](#versions)).

To report a vulnerability in the action itself, see [SECURITY.md](SECURITY.md).

## Inputs

| Input | Default | Description |
|---|---|---|
| `mode` | `build` | `build`, `detect` (scan only, emit matrix) or `publish` (publish the packages in `output-dir`) |
| `path` | `.` | Directory to scan |
| `project` | | Only these project ids (from the matrix) |
| `ecosystems` | `auto` | Restrict to e.g. `node,python` |
| `exclude` | | Directory globs to skip, e.g. `examples/**` |
| `max-depth` | `3` | Scan depth below `path` |
| `run-tests` | `false` | Run each ecosystem's tests before packaging |
| `setup-toolchains` | `true` | Install the toolchains the projects ask for |
| `cache` | `true` | Keep downloaded dependencies between runs (npm, pnpm, Yarn, Bun, pip, uv, Cargo, NuGet, Bundler, Composer, pub, Hex, Maven/Gradle/sbt, Go) |
| `output-dir` | `_packages` | Where packages are collected |
| `upload-artifacts` | `true` | Upload `output-dir` as a workflow artifact |
| `artifact-name` | `packages-<os>-<arch>[-<id>]` | Artifact name |
| `retention-days` | repo default | Artifact retention |
| `fail-fast` | `true` | Stop at the first failing project |
| `version` | tag | Version for Docker/Helm/nFPM/.NET/Go stamping |
| `go-targets` | runner platform | e.g. `linux/amd64,darwin/arm64,windows/amd64` |
| `docker-save` | `false` | Export images as `.tar` |
| `sbom` | `false` | An SBOM per project: `true`/`spdx` (SPDX 2.3 JSON), `cyclonedx`, or both (Syft 1.58.0, pinned) |
| `config` | `.github/package-builder.json` | Per-project overrides |

Publish mode:

| Input | Default | Description |
|---|---|---|
| `publish-to` | | `npm`, `pypi`, `nuget`, `rubygems`, `images`, `helm`, `github-release` |
| `dry-run` | `false` | Check everything, upload nothing |
| `skip-existing` | `true` | Leave versions that are already published alone |
| `github-token` | `GITHUB_TOKEN` | GitHub Releases, ghcr.io, GitHub Packages |
| `npm-registry`, `npm-tag`, `npm-stage` | npmjs.com, `latest`/`next`, `false` | npm registry, dist-tag, `npm stage publish` |
| `pypi-url` | PyPI | Python index upload URL |
| `nuget-source`, `nuget-user` | nuget.org | NuGet feed; nuget.org user for trusted publishing |
| `rubygems-host` | rubygems.org | Gem server |
| `image-prefix`, `image-tags` | `ghcr.io/<owner>` | Where images go, extra tags such as `latest` |
| `chart-prefix` | `ghcr.io/<owner>/charts` | OCI registry for Helm charts |
| `release-tag` | the pushed tag | GitHub Release to upload to |

## Outputs

| Output | Description |
|---|---|
| `matrix` | `[{id, ecosystem, path, name, runs-on}]` for `strategy.matrix.include` |
| `projects` | Full JSON description of every detected project |
| `ecosystems`, `project-count`, `version` | Detection summary |
| `artifacts` | `[{project, ecosystem, file, size, sha256}]` |
| `artifact-paths` | Newline-separated absolute paths |
| `count`, `output-dir`, `artifact-name` | Build summary |
| `docker-images` | Image references built locally |
| `failed` | Ids of failed projects |
| `cache-hit` | `true` when the dependency cache was restored from its exact key |
| `published` | Publish mode: `[{target, file, name, version, destination, status, detail, url}]` |
| `release-url` | Publish mode: the GitHub Release |

## Per-project configuration

Drop a `.github/package-builder.json` into the repository to tune what auto-detection decided.
Keys under `projects` are the ids printed by the detect step. Any phase (`setup`, `install`, `build`,
`test`, `package`) or `artifacts` you set **replaces** the generated one; strings are shell commands.

```json
{
  "exclude": ["examples/**"],
  "projects": {
    "go:.":                     { "toolchain": { "go": "1.23" }, "package": ["make release"], "artifacts": ["release/*.tar.gz"] },
    "node:web":                 { "env": { "NODE_ENV": "production" } },
    "dotnet:src/LegacyApp":     { "runs-on": "windows-latest" },
    "docker:tools/devcontainer": { "skip": "dev-only image" },
    "nfpm:packaging":           { "packagers": ["deb", "rpm", "archlinux"] },
    "rpm:packaging/rpm":        { "image": "almalinux:9", "defines": { "with_docs": "0" } }
  }
}
```

### RPM packages

A `.spec` file is built with `rpmbuild -ba`, which also runs its `%check` (skipped with `run-tests: false`).

* **Where:** in a `fedora:latest` container by default, so the spec gets the distribution it was written for. Set
  `image` (e.g. `almalinux:9`, `rockylinux/rockylinux:9`) to target another one. On a runner that is RPM-based itself
  (a self-hosted Fedora/RHEL runner, or a `container:` job), or one with `rpmbuild` and no Docker, it runs there instead.
* **Sources:** `Source0` is made from the checked-out sources as a tarball that unpacks to the directory
  `%setup`/`%autosetup` expects, so you build the commit, not a release download. Other sources and patches are
  taken from next to the spec, or downloaded when they are URLs. A spec in a packaging-only directory
  (`rpm/`, `packaging/`, `dist/`, `redhat/`, …) is built from the directory above it; `source-dir` overrides that.
* **Config keys** for an `rpm:` project: `image`, `defines` (macros passed as `--define`), `source-dir`, and
  `download-sources: true` to fetch a remote `Source0` instead of making it.

## Run it locally

No dependencies, Node.js ≥ 18:

```bash
node src/main.js detect --path ../my-repo            # what would be built, with which toolchains
node src/main.js build  --path ../my-repo --run-tests --output-dir /tmp/pkgs
node src/main.js publish --output-dir /tmp/pkgs --publish-to npm,pypi --dry-run
```

## Design notes

* **Zero runtime dependencies.** The action runs straight from the checkout: no `dist/` bundle, nothing to audit but this repo.
* **Supply chain.** Every third-party action is pinned to a full commit SHA; packages get a `SHA256SUMS` file ready for `attest-build-provenance`, and with `sbom` an SPDX or CycloneDX SBOM per project, made by a Syft release checked against its pinned SHA-256.
* **Safe output handling.** The output directory is only wiped if this action created it; artifacts from different projects never overwrite each other.
* **Publishing is a separate mode.** A build never publishes; `mode: publish` does, in a job of its own, with each registry's official client.
* **Dependency cache, not build cache.** Downloads are cached per job, keyed on the lockfiles, and saved only after a build that worked; every package is still built from the checkout.
* **Deliberately not done:** crates.io, Maven Central, Packagist, Hex and pub.dev, whose tools publish from the source tree or sign in their own way; multi-platform image manifests; package signing and PyPI attestations (use `attest-build-provenance` for provenance).

### Known limitations

* iOS / signed macOS and Android release builds need signing material and are out of scope.
* The cache holds downloads only. Build output (Rust's `target/`, Gradle's build cache, Docker layers) is built again on every run.
* With `mode: build` in a single job, the toolchain for each language is set up once, so a monorepo whose projects need *different* versions of the same toolchain should use the matrix pattern.

## Extending

Each ecosystem is a plain object in `src/ecosystems/` registered in `src/ecosystems/index.js`:

```js
module.exports = {
  id: 'zig', label: 'Zig', os: ['linux', 'macos', 'windows'],
  match: (names) => names.has('build.zig'),                       // cheap filename check
  detect: (ctx) => ({ name: 'app', claims: true, toolchain: { zig: ctx.versionFile(['.zig-version']) }, meta: {} }),
  requires: () => [['zig']],                                       // preflight: tools needed on PATH
  plan: (p, b) => ({ build: [['zig', 'build', '-Doptimize=ReleaseSafe']], test: [['zig', 'build', 'test']], package: [], artifacts: ['zig-out/bin/*'] }),
};
```

Add a fixture under `test/fixtures/`, extend `test/detect.test.js`, and the CI dogfooding matrix picks it up automatically.

## Development

```bash
node --test test/*.test.js
```

The wiki is written in [`docs/wiki/`](docs/wiki/) and reviewed like code. `test/wiki.test.js` checks its
links, anchors and coverage (every input, output and ecosystem), and
[`.github/workflows/wiki.yml`](.github/workflows/wiki.yml) publishes it to the GitHub wiki when it changes on `main` (it skips while Wikis are turned off in the repository settings).

CI (`.github/workflows/ci.yml`) runs unit tests on Linux, Windows and macOS, then uses the action on itself:
detect over `test/fixtures`, one e2e job per detected project, a Windows subset, one macOS job (unit tests
plus the npm, Gradle, Rust, CPack and Swift fixtures: free accounts get only 5 concurrent macOS runners)
and a Go cross-compile check. An e2e publish job sends the e2e packages to throwaway registries on the runner
(Verdaccio, pypiserver, a NuGet folder feed, a gem server and a registry for images and charts) with the real
clients, twice, and checks that they come back unchanged.

Releases are cut by pushing a `vX.Y.Z` tag: `.github/workflows/release.yml` runs the whole CI on it,
publishes the release and moves the major tag. See [RELEASING.md](RELEASING.md).

## License

MIT
