# Running locally

The action is a plain Node.js program, so you can run it on your machine: to see what it would detect, to
reproduce a failing build, or to work on the action itself.

## Requirements

* Node.js 18 or newer. Nothing else: the action has no dependencies to install.
* The build tools of your projects, on `PATH`. Locally, **no toolchain is installed**: the setup steps are part
  of `action.yml`, which only runs in a workflow. A missing tool fails its project with
  `required tool not found on PATH`.

## Get it

```bash
git clone https://github.com/RudraLabs-dev/universal-package-builder
git -C universal-package-builder checkout v1.3.1     # optional: the release you use in workflows
```

Optionally, `npm link` inside the clone gives you an `upb` command instead of `node …/src/main.js`.

## Detect

From the root of the repository you want to build:

```bash
node ../universal-package-builder/src/main.js detect
```

```text
Detected 2 project(s):
  • go:.                             Go                         my-repo  (go 1.22; runs-on ubuntu-latest)
  • docker:.                         Container image            my-repo  (runner default; runs-on ubuntu-latest)

Toolchain setup plan: go-version=1.22
```

The toolchain plan shows what a workflow run would install on *this* machine, so it depends on what you have
installed.

Add `--json` (or set `UPB_JSON=1`) to print the same information as JSON after the list: `env`, `projects`,
`matrix` and `toolchains`. To get the JSON alone:

```bash
node ../universal-package-builder/src/main.js detect --json | sed -n '/^{/,$p' > detect.json
```

## Build

```bash
node ../universal-package-builder/src/main.js build --run-tests
```

The packages land in `_packages/` of the current folder, with `SHA256SUMS`, exactly as in a workflow. A build
always runs from the start: the output folder of an earlier run is emptied first.

## Publish

[Publish mode](Publishing.md) runs locally too: to rehearse a release with your own credentials, or to try one
against a local registry such as Verdaccio.

```bash
node ../universal-package-builder/src/main.js publish --publish-to npm,pypi --dry-run
NODE_AUTH_TOKEN=… node ../universal-package-builder/src/main.js publish --publish-to npm --npm-registry http://localhost:4873/
```

It reads `_packages/` of the current folder (or `--output-dir`), checks its `SHA256SUMS`, and takes credentials
from the same [environment variables](Publishing.md#credentials) as in a workflow. Trusted publishing needs a
workflow run. For `github-release`, set `GITHUB_REPOSITORY=owner/repo` and pass the token as
`INPUT_GITHUB_TOKEN` rather than as a flag, which other users of the machine could see in the process list.
`twine` is installed into `upb-twine-<version>` in the system's temporary folder and reused.

## Options

Every [input](Inputs-and-Outputs.md#inputs) can be given as a flag with the same name:

| Form | Example | Sets |
|---|---|---|
| `--name value` | `--max-depth 2` | `max-depth` to `2` |
| `--name=value` | `--project=node:apps/web` | `project` to `node:apps/web` |
| `--name` | `--run-tests` | `run-tests` to `true` |

The first word that is not a flag is the mode, `detect`, `build` or `publish`; without one, the mode is `build`.
Lists are comma-separated, as in a workflow: `--ecosystems node,python`, `--go-targets linux/amd64,darwin/arm64`.
Use the `=` form for a value that starts with `--`.

Flags only set inputs. Under the hood, each one becomes the environment variable a workflow would set
(`--max-depth 2` → `INPUT_MAX_DEPTH=2`), so you can also set those variables directly.

## Paths

The workspace is the current folder, or `GITHUB_WORKSPACE` when that is set. Like in a workflow, `--path`,
`--output-dir` and `--config` are relative to it:

```bash
cd /tmp/try
node ~/src/universal-package-builder/src/main.js build --path ~/src/my-repo --output-dir pkgs
# packages in /tmp/try/pkgs
```

`--output-dir .` is refused (`output-dir must not be the workspace root`), because the output folder is emptied
on every run.

## Differences from a workflow run

| In a workflow | Locally |
|---|---|
| toolchains are set up | the tools on your `PATH` are used |
| packages are uploaded as an artifact | packages stay in the output folder |
| outputs and the job summary are written | neither (there is no `GITHUB_OUTPUT` or `GITHUB_STEP_SUMMARY`) |
| annotations (`::warning::`) and collapsible groups | plain `[warning]` lines and `=== title ===` headers |
| a tag build gets a version from the tag | no version, unless you pass `--version 1.2.3` |
| image names come from the repository name | image names come from the scanned folder's name |

To reproduce a tag build, set the variable a workflow would have:

```bash
GITHUB_REF=refs/tags/v1.2.3 node ../universal-package-builder/src/main.js build
```

Set `UPB_DEBUG=1` to get stack traces with errors.

## Work on the action itself

```bash
cd universal-package-builder
npm test                                              # unit and detection tests (node --test)
node src/main.js detect --path test/fixtures          # every fixture project
node src/main.js build --path test/fixtures/rust-cli  # build one fixture
```

`test/fixtures/` holds one small project per ecosystem, which CI builds and tests on every change;
`test/fixtures/detect-only/` holds layouts that only the detection tests look at. See
[Adding an ecosystem](Adding-an-Ecosystem.md) for how the pieces fit together.
