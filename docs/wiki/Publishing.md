# Publishing

`mode: publish` takes the packages a build produced and publishes them: to npm, PyPI, NuGet, RubyGems,
container registries, OCI registries for Helm charts, and GitHub Releases. Every upload goes through the
registry's own client (`npm`, `twine`, `dotnet`, `gem`, `docker` or `podman`, `helm`), or through the REST API
for GitHub Releases. Where the registry supports it, the job signs in with **trusted publishing** (OpenID
Connect), so no long-lived token is stored anywhere.

```yaml
- uses: RudraLabs-dev/universal-package-builder@v1
  with:
    mode: publish
    publish-to: npm, pypi, github-release
```

Publish mode reads only the files in [`output-dir`](Inputs-and-Outputs.md#output-dir). It does not scan the
repository, needs no checkout, and runs none of the repository's code.

* [Build in one job, publish in another](#build-in-one-job-publish-in-another)
* [What goes where](#what-goes-where)
* [Checksums](#checksums)
* [Credentials](#credentials)
* [Trusted publishing](#trusted-publishing)
* [Versions that are already published](#versions-that-are-already-published)
* [npm dist-tags and staged publishing](#npm-dist-tags-and-staged-publishing)
* [GitHub Releases](#github-releases)
* [Container images and Helm charts](#container-images-and-helm-charts)
* [Dry runs and pull requests](#dry-runs-and-pull-requests)
* [Order, failures and re-runs](#order-failures-and-re-runs)
* [Results](#results)
* [What publish mode does not do](#what-publish-mode-does-not-do)

## Build in one job, publish in another

The build runs your build scripts and the install scripts of every dependency. The publish job holds the
credentials. Keep them apart: the **build** job gets `contents: read` and no secrets, and the **publish**
job never checks out or runs the repository's code. It only downloads the finished packages and uploads them.

```yaml
name: Release

on:
  push:
    tags: ['v*']

permissions:
  contents: read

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
        with:
          run-tests: true
          docker-save: true            # also save images as .tar files, to push them below

  publish:
    needs: build
    runs-on: ubuntu-latest
    environment: release               # optional: required reviewers, and a name trusted publishers can check
    permissions:
      contents: write                  # GitHub Release
      id-token: write                  # trusted publishing (npm, PyPI, RubyGems, NuGet)
      packages: write                  # ghcr.io images and charts
    steps:
      - uses: actions/download-artifact@v8
        with:
          name: ${{ needs.build.outputs.artifact }}
          path: _packages
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: publish
          publish-to: npm, pypi, images, github-release
          image-tags: latest
```

A SHA-pinned copy is [`examples/publish.yml`](https://github.com/RudraLabs-dev/universal-package-builder/blob/main/examples/publish.yml).

For a monorepo built with a [matrix](Workflow-Recipes.md#monorepo-detect-once-fan-out), download every
artifact into its own folder. Each keeps its own `SHA256SUMS`, and publish mode checks them all:

```yaml
      - uses: actions/download-artifact@v8
        with:
          pattern: packages-*
          path: _packages              # _packages/<artifact name>/<ecosystem>/<file>
```

Grant only what the targets need: `id-token: write` only for trusted publishing, `packages: write` only for
GitHub Packages and ghcr.io, `contents: write` only for `github-release`. Publish mode itself needs no
permission at all.

## What goes where

Files are recognised by what is inside them, not only by their name, so a `.tgz` is published to npm only if
it holds `package/package.json`, and to Helm only if it holds `<chart>/Chart.yaml`.

| `publish-to` | Files | Client | Default destination | Credential (first one found) |
|---|---|---|---|---|
| `npm` | `.tgz` with `package/package.json` | `npm publish` | [`npm-registry`](Inputs-and-Outputs.md#npm-registry): `https://registry.npmjs.org/` | `NODE_AUTH_TOKEN`, `NPM_TOKEN`; [`github-token`](Inputs-and-Outputs.md#github-token) for `npm.pkg.github.com`; trusted publishing |
| `pypi` | wheels (`.whl`) and sdists (`.tar.gz` with `PKG-INFO`) | `twine upload` | [`pypi-url`](Inputs-and-Outputs.md#pypi-url): `https://upload.pypi.org/legacy/` | `PYPI_TOKEN`, `PYPI_API_TOKEN`, `TWINE_PASSWORD` (with `TWINE_USERNAME`); trusted publishing |
| `nuget` | `.nupkg` | `dotnet nuget push` | [`nuget-source`](Inputs-and-Outputs.md#nuget-source): `https://api.nuget.org/v3/index.json` | `NUGET_API_KEY`; `github-token` for `nuget.pkg.github.com`; trusted publishing with [`nuget-user`](Inputs-and-Outputs.md#nuget-user); none for a folder |
| `rubygems` | `.gem` | `gem push` | [`rubygems-host`](Inputs-and-Outputs.md#rubygems-host): `https://rubygems.org` | `GEM_HOST_API_KEY`, `RUBYGEMS_API_KEY`; trusted publishing |
| `images` | image tarballs from `docker save` (with `manifest.json`, or an OCI layout) | `docker` or `podman` | [`image-prefix`](Inputs-and-Outputs.md#image-prefix): `ghcr.io/<owner>` | `REGISTRY_USERNAME` + `REGISTRY_PASSWORD`; `github-token` for `ghcr.io`; the runner's existing login |
| `helm` | `.tgz` with `<chart>/Chart.yaml` | `helm push` | [`chart-prefix`](Inputs-and-Outputs.md#chart-prefix): `ghcr.io/<owner>/charts` | as for `images` |
| `github-release` | every file except image tarballs | REST API | the release of the pushed tag, or [`release-tag`](Inputs-and-Outputs.md#release-tag) | `github-token` (the job's `GITHUB_TOKEN` by default) |

Package names and versions are read from the files: `package.json` in an npm tarball, `PKG-INFO` in an sdist,
the file name of a wheel, the `.nuspec` in a `.nupkg`, the gemspec in a `.gem`, `Chart.yaml` in a chart and
the image tags recorded by `docker save`. Other files (jars, binaries, `.deb`, `.rpm`, …) go only to a
GitHub Release.

A target in `publish-to` that has no file is a warning, not an error. If none of the listed targets has a
file, the step fails with `nothing to publish`.

### Clients and toolchains

Before publishing, a planning pass looks at the files and sets up only what the selected targets are missing
(unless [`setup-toolchains`](Inputs-and-Outputs.md#setup-toolchains) is `false`):

| Need | What is set up |
|---|---|
| Python files for `pypi` | Python 3 (`actions/setup-python`), then `twine` 7.0.0 in a virtual environment under `RUNNER_TEMP`, reused by later publish steps of the job |
| npm trusted publishing or `npm-stage` on Node.js older than 22.14 | Node.js 24 |
| npm trusted publishing with npm older than 11.5.1, or `npm-stage` with npm older than 11.15.0 | npm 11.21.3, installed for this step only in a temporary folder |
| `.nupkg` files and no `dotnet` | the .NET 10 SDK |
| `.gem` files and no `gem` | Ruby |
| charts and no `helm` | Helm |

`docker` or `podman` is never installed: GitHub's Linux runners have Docker.

## Checksums

Every `SHA256SUMS` file below `output-dir` is checked before anything is uploaded, each against the files in
its own folder:

* A file whose hash does not match **stops the step: nothing is published.**
* A file listed in `SHA256SUMS` but missing is a warning.
* A file that no `SHA256SUMS` lists is published, and named in a notice.

So a package that changed between the build job and the publish job is never uploaded.

## Credentials

Credentials are read from the step's environment. Set them in the step's `env:`, from secrets:

```yaml
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: publish
          publish-to: npm, nuget
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
          NUGET_API_KEY: ${{ secrets.NUGET_API_KEY }}
```

For each target the first credential in the [table above](#what-goes-where) is used; the log names it
(`credential: NPM_TOKEN`). When none is set, npm, PyPI and RubyGems use [trusted publishing](#trusted-publishing)
if the job has `id-token: write` (NuGet too, with [`nuget-user`](Inputs-and-Outputs.md#nuget-user)), and
otherwise fail with what to set. Images and charts then rely on a login made earlier in the job, for example
by `docker/login-action`.

| Variable | Target |
|---|---|
| `NODE_AUTH_TOKEN` or `NPM_TOKEN` | `npm` |
| `PYPI_TOKEN`, `PYPI_API_TOKEN`, or `TWINE_PASSWORD` (user `TWINE_USERNAME`, else `__token__`) | `pypi` |
| `NUGET_API_KEY` | `nuget` |
| `GEM_HOST_API_KEY` or `RUBYGEMS_API_KEY` | `rubygems` |
| `REGISTRY_USERNAME` and `REGISTRY_PASSWORD` | `images` and `helm` |

`REGISTRY_USERNAME` and `REGISTRY_PASSWORD` are used for the registry of `image-prefix` and the one of
`chart-prefix`. When images and charts go to different registries, publish them in two steps.

### GitHub's own registries

[`github-token`](Inputs-and-Outputs.md#github-token) (the job's `GITHUB_TOKEN` unless you pass another) is used
for GitHub Releases, and, when no other credential is set, for:

* `ghcr.io` images and charts, as `GITHUB_ACTOR`;
* npm on `npm-registry: https://npm.pkg.github.com`;
* NuGet on `nuget-source: https://nuget.pkg.github.com/<OWNER>/index.json`.

These need `permissions: packages: write`. A package on GitHub Packages that is linked to another repository
also needs that repository to be given access in the package's settings.

### How credentials are kept apart

* Each client runs with a clean environment: none of the action's inputs, and none of the credential
  variables above (nor `GITHUB_TOKEN`, `GH_TOKEN` or the runner's token variables) except its own.
* npm reads its token from a temporary user config that holds `${UPB_NPM_TOKEN}`, not the token itself.
* `docker login` and `helm registry login` read the password from stdin and write to a temporary config folder
  (`DOCKER_CONFIG`, `REGISTRY_AUTH_FILE` for podman, `HELM_REGISTRY_CONFIG`) that is deleted afterwards. The
  runner's own Docker and Helm configuration is not touched.
* Every token, including those minted by trusted publishing, is masked in the log, and removed from the
  messages the action prints.
* The clients run in a temporary folder, so an `.npmrc`, `NuGet.Config` or `global.json` in the checkout plays
  no part, even when the build and the publish steps share a job.

## Trusted publishing

With trusted publishing the registry trusts a workflow instead of a token. The publish job asks GitHub for a
short-lived OIDC token, and the registry swaps it for a short-lived upload token after checking which
repository, workflow file and environment it comes from. Nothing to store, nothing to rotate.

What you do once per package, on the registry:

| Registry | Where | Note |
|---|---|---|
| npm | the package's settings on npmjs.com: *Trusted Publisher*, GitHub Actions | The package must exist, so publish its first version with a token. npm signs provenance automatically for public packages from public repositories. |
| PyPI, TestPyPI | the project's *Publishing* settings; for a project that does not exist yet, a *pending publisher* in your account's *Publishing* page | Works with any index that implements PyPI's OIDC API (`/_/oidc/audience`, `/_/oidc/mint-token`). |
| RubyGems | the gem's *Trusted publishers* page on rubygems.org | The gem must exist. |
| NuGet.org | *Trusted Publishing* in your nuget.org account | Set [`nuget-user`](Inputs-and-Outputs.md#nuget-user) to the nuget.org user (profile name, not email) that owns the policy. |

Each registry asks for the repository owner and name, the **workflow file name** (for example `release.yml`,
the file that holds the publish job) and, optionally, the **environment**. They must match the run exactly.
Then give the publish job:

```yaml
    environment: release     # only if the trusted publisher names one
    permissions:
      id-token: write
```

and set no token for that target. In the log the credential reads `trusted publishing (OIDC)`.

npm does the exchange itself (npm 11.5.1 and Node.js 22.14 or newer; the action provides both, see
[Clients and toolchains](#clients-and-toolchains)). For PyPI, RubyGems and NuGet the action does it, in the
same way as the registries' own actions (`pypa/gh-action-pypi-publish`,
`rubygems/configure-rubygems-credentials`, `NuGet/login`).

A refused exchange stops that target with the registry's reason, for example
`invalid-publisher: valid token, but no corresponding publisher`. It almost always means that one of owner,
repository, workflow file name or environment differs from what the registry has.

## Versions that are already published

[`skip-existing`](Inputs-and-Outputs.md#skip-existing) (default `true`) makes publishing safe to repeat: a
version that is already there is reported as `exists` and left alone. With `false` it fails the step.

| Target | How an existing version is found |
|---|---|
| `npm` | `npm view <name> versions` before publishing; npm's own "cannot publish over" answer |
| `pypi` | on pypi.org and test.pypi.org, `twine upload --skip-existing`; on other indexes, the index's answer (HTTP 409, or 400 with "already exists") |
| `nuget` | `dotnet nuget push --skip-duplicate` and the feed's answer; a folder feed is looked in first, because a flat folder ignores `--skip-duplicate` and overwrites |
| `rubygems` | the host's version list (`/api/v1/versions/<gem>.json`), then the "Repushing of gem versions is not allowed" answer |
| `helm` | `helm show chart` for the version before pushing |
| `github-release` | an asset of the same name, compared by its SHA-256 digest |
| `images` | not checked: tags are pushed again |

Two cases fail even with `skip-existing: true`:

* A release asset with the same name and a **different** digest. The file was rebuilt with other content;
  publish a new version, or delete the asset first.
* Two different files with the same name for one release (from two artifacts). Release assets are flat, so
  rename one in its build. The SBOMs of a project built on several runners are such files: write them in one
  of the jobs (see [`sbom`](Inputs-and-Outputs.md#sbom)).

Image tags are pushed again on purpose: a registry moves a tag to the new image, which is what tags such as
`latest` are for. Charts are checked because a chart version is expected to stay as it was published, while
an OCI registry would silently move it too.

## npm dist-tags and staged publishing

The dist-tag of each npm package is, in this order:

1. [`npm-tag`](Inputs-and-Outputs.md#npm-tag), when set;
2. `publishConfig.tag` in its `package.json`;
3. `next` for a prerelease version (`2.0.0-rc.1`), since npm refuses to publish a prerelease as `latest`;
4. `latest`.

npm moves `latest` only forward. Publishing `1.4.3` when `2.0.0` is already out, without a tag, fails with
`set npm-tag (for example npm-tag: v1) to publish an older line`, before anything is uploaded.

Packages with `"private": true` are reported as `skipped`. Scoped packages are private on npmjs.com by
default: add `"publishConfig": { "access": "public" }` to their `package.json`. A package whose
`publishConfig.registry` differs from `npm-registry` fails: npm would send it to that registry with a
credential meant for another one. Publish it in a step with `npm-registry` set to that registry.

With [`npm-stage: true`](Inputs-and-Outputs.md#npm-stage) the packages go out with `npm stage publish`: npm
holds each version until a maintainer approves it on npmjs.com, and the result is `staged`. npm trusted
publishers created after 3 September 2026 accept only staged publishes unless their settings on npmjs.com say
otherwise.

Provenance: with trusted publishing npm adds it by itself. With a token, add
`"publishConfig": { "provenance": true }` and give the job `id-token: write`.

## GitHub Releases

`github-release` uploads every package file to the release of [`release-tag`](Inputs-and-Outputs.md#release-tag),
or, on a tag build, of the pushed tag. It needs `permissions: contents: write`.

```mermaid
flowchart LR
  A{Release for<br/>the tag?} -- yes --> U[Upload the files<br/>it does not have]
  A -- no --> T{Tag exists?}
  T -- no --> X[Fail: push the tag first]
  T -- yes --> D[Create a draft<br/>with generated notes] --> U
  U --> S[Upload SHA256SUMS] --> P{Draft created<br/>by this run?}
  P -- yes --> PUB[Publish it]
  P -- no --> E[Leave the release as it was]
```

* A new release starts as a **draft**, is filled, and is published only once every upload worked. A failed
  run leaves a draft, never a half-filled public release; re-run the job to finish it.
* The release notes are generated by GitHub. A tag with a `-` (`v2.0.0-rc.1`) makes a prerelease. Other
  releases are marked "latest" when they are the newest by date and version, as GitHub does for releases
  made on the web.
* A release that already exists, published or draft, is only added to: the action never publishes a draft it
  did not create, and never changes the notes.
* Assets are named after the file, without its folder. Existing assets are compared by digest, as described
  [above](#versions-that-are-already-published).
* A `SHA256SUMS` asset lists every file of the run. It is replaced only when its content changes.
* Image tarballs are left out: push them with `images`.
* A published **immutable** release takes no new assets. The action warns, and uploads to it fail.

The `release-url` output holds the release's address.

## Container images and Helm charts

### images

Each image tarball (from [`docker-save: true`](Inputs-and-Outputs.md#docker-save)) is loaded, tagged and
pushed:

```text
saved as      acme-web:1.4.0
pushed as     ghcr.io/acme/acme-web:1.4.0        <image-prefix>/<last part of the name>:<tag>
and           ghcr.io/acme/acme-web:latest       one per entry of image-tags
```

* `image-prefix` is lowercased. Without it, images go to `ghcr.io/<owner>`.
* Every tag the tarball holds is pushed, plus every [`image-tags`](Inputs-and-Outputs.md#image-tags) entry.
* A tarball is one platform. If two tarballs would push the same reference (the same image built on two
  runners), the second fails: publish mode does not build multi-platform manifests. Give each build its own
  tag, or use `docker/build-push-action` for multi-platform images.
* New packages on ghcr.io are private. Change their visibility in the package's settings. The
  `org.opencontainers.image.source` label added by the build links them to the repository.

### helm

Each chart is pushed with `helm push <chart>.tgz oci://<chart-prefix>` and ends up as
`<chart-prefix>/<chart name>:<chart version>`. Without `chart-prefix`, charts go to `ghcr.io/<owner>/charts`.
Install one with:

```bash
helm install web oci://ghcr.io/acme/charts/web --version 1.4.0
```

A registry on `localhost` or `127.0.0.1` is used over plain HTTP (`--plain-http`), for tests with a local
registry.

## Dry runs and pull requests

[`dry-run: true`](Inputs-and-Outputs.md#dry-run) goes through everything except the uploads:

* checks the checksums, and finds the credential of each target (without a trusted publishing exchange);
* sets up the clients and runs the checks that change nothing: `twine check`, `npm publish --dry-run`,
  `npm view`, the RubyGems version list, `helm show chart`, and reading the GitHub release;
* reports every package as `dry-run`, or `exists` when it is already there.

Publish mode **refuses to publish from `pull_request` and `pull_request_target` runs**, unless `dry-run` is
on. A pull request may rehearse a release, never make one:

```yaml
      - uses: RudraLabs-dev/universal-package-builder@v1
        with:
          mode: publish
          publish-to: npm, pypi
          dry-run: ${{ github.event_name == 'pull_request' }}
```

## Order, failures and re-runs

Targets run in a fixed order, whatever the order of `publish-to`: `npm`, `pypi`, `nuget`, `rubygems`,
`images`, `helm`, then `github-release`, so the release comes last, after the registries.

* With [`fail-fast: true`](Inputs-and-Outputs.md#fail-fast) (default) the first failed upload stops
  publishing: what is left is reported as `not-run`, and a release this run created stays a draft.
* With `fail-fast: false` every package is attempted.
* Either way, the step fails if anything failed.

Because existing versions are skipped, the fix for a failed publish job is usually **Re-run failed jobs**:
what was published is reported as `exists`, and the rest goes out.

## Results

The log has one group per target, such as `🚀 PyPI → https://upload.pypi.org/legacy/`, with the result of
each package. The job summary has a table of every package, with links to its page on npmjs.com, PyPI,
NuGet.org, RubyGems.org or ghcr.io, and to the release assets.

The [`published`](Inputs-and-Outputs.md#publish-outputs) output is a JSON array, one entry per file:

```json
[
  {
    "target": "npm",
    "file": "node/acme-web-1.4.0.tgz",
    "name": "@acme/web",
    "version": "1.4.0",
    "destination": "https://registry.npmjs.org/",
    "status": "published",
    "detail": "",
    "url": "https://www.npmjs.com/package/@acme/web/v/1.4.0"
  }
]
```

| `status` | Meaning |
|---|---|
| `published` | uploaded by this run |
| `staged` | uploaded with `npm stage publish`, waiting for approval on npmjs.com |
| `exists` | already there, left alone |
| `dry-run` | would be uploaded |
| `skipped` | not meant to be published (`"private": true`) |
| `failed` | the upload failed; `detail` says why |
| `not-run` | not attempted, because of an earlier failure with `fail-fast` |

Read it in a later step, for example:

```yaml
      - name: Announce
        env:
          PUBLISHED: ${{ steps.publish.outputs.published }}
        run: echo "$PUBLISHED" | jq -r '.[] | select(.status == "published") | "\(.name) \(.version) → \(.target)"'
```

## What publish mode does not do

* **crates.io, Maven Central, Packagist, Hex, pub.dev, Go modules.** Their tools publish from the source tree
  (`cargo publish`, `mix hex.publish`, `dart pub publish`), sign and bundle in their own way (Maven Central),
  or read the repository itself (Packagist, the Go module proxy). Run those tools in a job of their own.
* **Multi-platform images.** See [images](#images).
* **Signatures.** Packages are not signed and PyPI attestations (PEP 740) are not made. For build provenance,
  run `actions/attest-build-provenance` over the `SHA256SUMS` files before publishing, as in
  [Release on a tag with provenance](Workflow-Recipes.md#release-on-a-tag-with-provenance).
* **Trusted publishing for a package that does not exist yet**, on npm and RubyGems: publish the first
  version with a token.
* **Deleting or replacing** published versions, or moving npm dist-tags of existing versions.
