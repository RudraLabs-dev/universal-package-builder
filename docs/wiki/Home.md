# Universal Package Builder

Universal Package Builder is a GitHub Action that reads a repository and the runner it runs on, works out
which projects live in the repository, installs the toolchain versions those projects ask for, and builds
their distributable packages: npm tarballs, wheels, jars, crates, NuGet packages, gems, `.deb` and `.rpm`
files, Helm charts, container images and more. In a later job it can publish them: to npm, PyPI, NuGet,
RubyGems, container registries and GitHub Releases, with trusted publishing where the registry offers it.

```yaml
- uses: actions/checkout@v7
- uses: RudraLabs-dev/universal-package-builder@v1
```

That is the whole setup for most repositories. The packages land in `_packages/<ecosystem>/` together
with a `SHA256SUMS` file, are uploaded as a workflow artifact, and a summary table is written to the job page.

This wiki is the full manual. The [README](https://github.com/RudraLabs-dev/universal-package-builder#readme)
is the short version. Everything here describes **v1.3.0**, the release `@v1` points to.

## Find your way

| You want to… | Read |
|---|---|
| add the action to a repository and understand the first run | [Getting started](Getting-Started.md) |
| copy a ready-made workflow: monorepo matrix, tag release, cross-OS, self-hosted | [Workflow recipes](Workflow-Recipes.md) |
| publish the packages to npm, PyPI, NuGet, RubyGems, ghcr.io or a GitHub Release | [Publishing](Publishing.md) |
| look up an input, an output or the log and summary format | [Inputs and outputs](Inputs-and-Outputs.md) |
| change what gets built for one project | [Configuration](Configuration.md) |
| know exactly which commands run for your language and what they produce | [Ecosystems](Ecosystems.md) |
| know which Node, Java, Python… version you get, and on which runner | [Toolchains and runners](Toolchains-and-Runners.md) |
| understand the internals | [How it works](How-It-Works.md) |
| use it safely with pull requests, secrets and releases | [Security](Security.md) |
| choose between `@v1`, `@v1.3.0` and a commit SHA | [Versions and releases](Versions-and-Releases.md) |
| fix a failing run | [Troubleshooting](Troubleshooting.md) |
| try it on your own machine | [Running locally](Running-Locally.md) |
| support another build tool | [Adding an ecosystem](Adding-an-Ecosystem.md) |

## What it builds

| Family | Ecosystems (ids) | Typical packages |
|---|---|---|
| JavaScript / TypeScript | `node` (npm, pnpm, Yarn classic and Berry, Bun) | `.tgz` per public package, or a `.tar.gz` of an app's `dist/` |
| Python | `python` (uv, pip, Poetry, PDM, Hatch, any PEP 517 backend) | sdist `.tar.gz` and wheel `.whl` |
| JVM | `maven`, `gradle` (including Android), `sbt` | `.jar`, `.war`, `.ear`, distributions, `.apk`, `.aab`, `.aar` |
| Go | `go` (plain `go build` or GoReleaser) | binaries, optionally cross-compiled |
| Rust | `rust` (Cargo, workspaces) | release binaries and `.crate` files |
| .NET | `dotnet` (C#, F#, VB; solutions and projects) | `.nupkg` |
| Ruby, PHP | `ruby`, `php` | `.gem`, Composer `.zip` |
| Dart, Elixir, Swift | `dart` (Dart and Flutter), `elixir`, `swift` | executables, Flutter bundles and `.apk`, Hex `.tar`, `mix release` archives |
| C and C++ | `cmake` (with CPack), `autotools`, `make` | CPack packages, install trees, `make dist` tarballs |
| Packaging formats | `docker`, `helm`, `debian`, `rpm`, `nfpm` | container images, chart `.tgz`, `.deb`, `.rpm`, `.apk` |

Every ecosystem is built end to end on real GitHub-hosted runners in the action's own CI on every change.
The details per ecosystem are on the [Ecosystems](Ecosystems.md) page.

## How a run looks

```mermaid
flowchart LR
  A[actions/checkout] --> B[Detect<br/>scan manifests,<br/>probe the runner]
  B --> C[Set up only the<br/>toolchains needed]
  C --> D[Build each project<br/>setup → install → build<br/>→ test → package]
  D --> E[_packages/ per ecosystem<br/>+ SHA256SUMS]
  E --> F[Workflow artifact<br/>+ job summary]
  B -. mode: detect .-> M[Build matrix<br/>one job per project]
```

1. **Detect.** The action walks the directory tree, recognises projects by their manifests (`package.json`,
   `pyproject.toml`, `pom.xml`, `go.mod`, `Cargo.toml`, `*.csproj`, …), reads the toolchain versions they pin,
   and checks which tools the runner already has.
2. **Set up.** It runs only the `setup-*` steps that are needed: a pinned version that is missing, or a tool
   that is not on the runner at all. A tool that is already installed and not pinned is left alone.
3. **Build.** Each project goes through the same five phases. The commands depend on the ecosystem and are
   echoed in the log, so you can see and reproduce every step.
4. **Collect.** Packages are copied to `_packages/<ecosystem>/`, hashed into `SHA256SUMS`, uploaded as an
   artifact and listed in the job summary and the step outputs.

With `mode: detect` the action stops after step 1 and emits a matrix, so a monorepo can build every project
in its own job, on the runner that project needs. See [Workflow recipes](Workflow-Recipes.md#monorepo-detect-once-fan-out).

With `mode: publish`, in a job that downloaded the artifact, it checks the packages against `SHA256SUMS` and
publishes each one to its registry with the registry's own client. See [Publishing](Publishing.md).

## Design in three lines

* **No runtime dependencies.** The action is plain Node.js, runs straight from its checkout, and has no
  bundle to audit. Third-party actions it uses are pinned to full commit SHAs.
* **Your build, not ours.** It runs the commands each ecosystem's own tooling expects (`npm pack`,
  `python -m build`, `mvn package`, `cargo build`, …), so packages match what you would build by hand.
* **Safe by default.** A build needs only `contents: read` and publishes nothing; publishing is a separate
  mode, for a job that never runs the repository's code. It only ever wipes an output folder it created itself.

## About this wiki

The pages are kept in the repository under
[`docs/wiki/`](https://github.com/RudraLabs-dev/universal-package-builder/tree/main/docs/wiki) and published
here by a workflow. To fix or improve a page, open a pull request against those files; edits made directly
in the wiki are overwritten by the next sync.
