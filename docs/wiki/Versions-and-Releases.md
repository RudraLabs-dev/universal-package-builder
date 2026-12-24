# Versions and releases

How the action is versioned, which reference to put after `@`, and how a release is made.

## Choose a version

Every release has an exact tag, such as `v1.1.0`, and moves the floating major tag `v1` to the newest
`v1.x.y`.

| You write | You get | Use it when |
|---|---|---|
| `@v1` | the newest `v1.x.y`: fixes and new features, never a breaking change | most workflows |
| `@v1.1.0` | exactly that release | you upgrade by hand, after reading the notes |
| `@<full commit SHA> # v1.1.0` | exactly that commit, even if a tag were moved | strict supply-chain policies |

With an exact tag or a SHA, let Dependabot or Renovate open the upgrade pull requests; see
[Pin what you run](Security.md#pin-what-you-run).

## What counts as a breaking change

A new major version (`v2`) is made only for a breaking change:

* an input or an output is removed or renamed;
* a default changes what gets built or uploaded;
* the layout of the artifact changes;
* a higher minimum runner or Node.js version is required.

Everything else is a **minor** release (new ecosystems, new inputs, new outputs) or a **patch** release
(fixes). A minor release can detect projects that were not detected before, as v1.1.0 did with RPM spec
files. If that is unwelcome, [`skip`](Configuration.md#common-keys) the new projects or limit
[`ecosystems`](Inputs-and-Outputs.md#ecosystems).

## When a new major comes out

`@v1` keeps working and keeps pointing to the newest `v1.x.y`. It never jumps to `v2`. Move to `@v2` when you
are ready, using its release notes, which list what to change. The old major gets fixes on its own branch
(`releases/v1`), so a `v1` fix never brings `v2` changes with it. How long the old major gets security fixes is
announced in the new major's release notes.

| Version | Supported |
|---|---|
| `v1` (latest `v1.x.y`) | ✅ |

## Prereleases

Release candidates are tagged `vX.Y.Z-rc.N`, for example `v1.0.0-rc.1`. They are marked as prereleases on
GitHub, and no floating tag moves for them. Pin one like any release: `@v1.0.0-rc.1`.

## Version history

| Version | Highlights |
|---|---|
| [v1.3.1](https://github.com/RudraLabs-dev/universal-package-builder/releases/tag/v1.3.1) | Syft 1.58.0 for SBOMs, now also pinned for Windows on Arm; `setup-sbt` 1.6.1, `setup-php` 2.41.0 and `setup-dart` 1.9.0. |
| [v1.3.0](https://github.com/RudraLabs-dev/universal-package-builder/releases/tag/v1.3.0) | New `sbom` input: SPDX or CycloneDX SBOMs for every project, made with a pinned and checksum-verified Syft. The dependency cache now covers npm, pnpm, Yarn, Bun, pip, uv, Cargo, NuGet, Bundler, Composer, pub and Hex, with a new `cache-hit` output. See [Caching](Toolchains-and-Runners.md#caching). |
| [v1.2.0](https://github.com/RudraLabs-dev/universal-package-builder/releases/tag/v1.2.0) | New `publish` mode: npm, PyPI, NuGet, RubyGems, container images, Helm charts and GitHub Releases, with trusted publishing (OIDC), checksum checks and safe re-runs. See [Publishing](Publishing.md). |
| [v1.1.0](https://github.com/RudraLabs-dev/universal-package-builder/releases/tag/v1.1.0) | New `rpm` ecosystem for `.spec` files. sbt, Dart/Flutter, Elixir, Swift and Autotools out of beta, built end to end in CI, with fixes for sbt 2 output, test steps without test folders, and Hex/Rebar installs. |
| [v1.0.0](https://github.com/RudraLabs-dev/universal-package-builder/releases/tag/v1.0.0) | First stable release: 20 ecosystems, toolchain detection, detect mode with a build matrix, per-project configuration, `SHA256SUMS`. |
| [v1.0.0-rc.1](https://github.com/RudraLabs-dev/universal-package-builder/releases/tag/v1.0.0-rc.1) | Release candidate of v1.0.0. |

All releases, with their full notes, are on the
[Releases page](https://github.com/RudraLabs-dev/universal-package-builder/releases).

## Package versions

The version of the *action* is not the version of *your* packages. Your packages get theirs from their
manifests, and on tag builds from the tag: see [`version`](Inputs-and-Outputs.md#version).

## How a release is made

This part is for maintainers. The full procedure, including fixes for older majors, is in
[RELEASING.md](https://github.com/RudraLabs-dev/universal-package-builder/blob/main/RELEASING.md).

A release starts in one of two ways:

* push a tag `vX.Y.Z` (or `vX.Y.Z-rc.N`) on a commit of `main`, or of `releases/vX` for an older major;
* or run **Actions → Release → Run workflow** on the branch and enter the version. The tag is created only
  once CI has passed.

The **Release** workflow then:

1. **Plans:** checks the version format, that the commit is on `main` or `releases/vX`, and that an older
   major is not released from `main`.
2. **Tests:** runs the whole CI on the commit: unit tests on Linux, Windows and macOS, and an end-to-end
   build of every fixture project with the action itself.
3. **Publishes:** creates the GitHub release with generated notes, starting from the previous release of the
   same major, with the text of `.github/release-notes/vX.Y.Z.md` above them when that file exists. It moves
   `v1` to the new tag when this is the highest `v1.x.y`, and marks the release "Latest" only when it is the
   highest stable release of all.

If CI fails, nothing is published and `v1` stays where it was.

Version numbers follow [semantic versioning](https://semver.org/): patch for fixes, minor for anything new that
leaves existing workflows building the same packages, major for the breaking changes listed above.
