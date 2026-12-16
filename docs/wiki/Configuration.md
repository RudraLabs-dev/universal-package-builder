# Configuration

Detection gets most repositories right without any configuration. When it does not, a JSON file tells the
action what to do differently, per project.

## Where the file lives

The action reads the first of these that exists:

1. the file named by the [`config`](Inputs-and-Outputs.md#config) input (relative to the workspace);
2. `<path>/.github/package-builder.json`;
3. `<path>/package-builder.json`.

`<path>` is the [`path`](Inputs-and-Outputs.md#path) input. The log says which file was used
(`Using config .github/package-builder.json`). The file must be valid JSON: comments are not allowed, but
unknown keys are ignored, so a `"$comment"` key works as a comment.

## Structure

```json
{
  "$comment": "Project ids are printed by the detect step.",
  "exclude": ["examples/**", "test/fixtures/**"],
  "projects": {
    "node:.":                 { "build": ["npm run build:prod"], "env": { "NODE_ENV": "production" } },
    "go:.":                   { "toolchain": { "go": "1.23" }, "package": ["make release"], "artifacts": ["release/*.tar.gz"] },
    "dotnet:src/LegacyApp":   { "runs-on": "windows-latest" },
    "docker:tools/devcontainer": { "skip": "dev-only image" },
    "nfpm:packaging":         { "packagers": ["deb", "rpm", "archlinux"] },
    "dart:app":               { "flutterTargets": ["apk", "web"] },
    "rpm:packaging/rpm":      { "image": "almalinux:9", "defines": { "with_docs": "0" } }
  }
}
```

| Top-level key | Type | Meaning |
|---|---|---|
| `exclude` | array of globs | Added to the [`exclude`](Inputs-and-Outputs.md#exclude) input. |
| `projects` | object | Settings per project id. |

## Project ids

A project id is `<ecosystem>:<path>`, with the path relative to the scan root and `.` for the root itself:
`node:.`, `python:tools/cli`, `rpm:packaging/rpm`. Copy them from the detect step's log, the job summary or the
`projects` output.

An id in the file that matches no detected project is ignored without a warning. If a setting seems to have no
effect, check the id first.

## Common keys

These work for every ecosystem.

| Key | Type | Effect |
|---|---|---|
| `skip` | string or `true` | Do not build the project. A string is shown as the reason in the log and the summary. Skipped projects are left out of the matrix. |
| `runs-on` | string | Runner label for the project's job in the [matrix](Workflow-Recipes.md#monorepo-detect-once-fan-out). One label. It does not move a project in a single-job build. |
| `toolchain` | object | Replaces detected versions: `{ "node": "22", "java": "17", "java-distribution": "zulu" }`. The keys are listed in [Toolchains and runners](Toolchains-and-Runners.md#toolchains). |
| `env` | object | Extra environment variables for every command of the project. |
| `setup`, `install`, `build`, `test`, `package` | string or array of strings | **Replaces** that phase. Each string is one shell command. |
| `artifacts` | array of globs | **Replaces** the files collected after the build. |

### Replacing a phase

A project is built in five phases, always in this order: `setup`, `install`, `build`, `test` (only with
`run-tests: true`), `package`. Setting a phase replaces every command the action would have run in it; the
other phases stay as detected.

```json
{
  "projects": {
    "node:web": {
      "build": ["pnpm run lint", "pnpm run build -- --mode production"],
      "test": "pnpm run test:ci"
    }
  }
}
```

* Commands run in the project's directory, through the system shell: `sh` on Linux and macOS, `cmd.exe` on
  Windows. Write them for the runner they will run on.
* An empty array turns a phase off: `"test": []`.
* The generated commands are printed in the log as `$ …` lines. Copy them as a starting point when you only
  want to add a step.
* The [Ecosystems](Ecosystems.md) page lists what each phase does by default.

### Choosing the files to collect

After the phases ran, the action collects:

1. every new file in `<output-dir>/<ecosystem>/` (where most ecosystems write their packages directly), and
2. every file matching the ecosystem's artifact globs, relative to the project directory, copied into
   `<output-dir>/<ecosystem>/`.

`artifacts` replaces the globs of step 2. Patterns support `*`, `?`, `**`, `{a,b}`, `!` to exclude, and `../`
to reach above the project directory:

```json
{
  "projects": {
    "go:.": { "package": ["make release"], "artifacts": ["release/*.tar.gz", "!release/*-debug.tar.gz"] }
  }
}
```

A file never overwrites another one: if two projects produce `app.tar.gz`, the second becomes `app-2.tar.gz`.

## Ecosystem keys

| Ecosystem | Key | Type | Effect |
|---|---|---|---|
| `nfpm` | `packagers` | array | Packagers to run. Default `["deb", "rpm", "apk"]`; nFPM also supports `archlinux`. |
| `dart` (Flutter apps) | `flutterTargets` | array | `flutter build` targets. Default per runner: Linux `apk`, `linux`, `web`; macOS `macos`; Windows `windows`. Only targets whose platform folder exists (`android/`, `web/`, …) are built. |
| `rpm` | `image` | string | Container image to build in, e.g. `almalinux:9`. Default `fedora:latest`. Setting it always builds in a container. |
| `rpm` | `defines` | object | RPM macros, passed as `--define "name value"`. |
| `rpm` | `source-dir` | string | Directory `Source0` is made from, relative to the spec's directory. |
| `rpm` | `download-sources` | boolean | Download a remote `Source0` instead of making it from the checkout. |

The RPM keys are explained in [rpm](Ecosystems.md#rpm).

## Examples

**Pin a different JDK for one Gradle project.**

```json
{ "projects": { "gradle:android": { "toolchain": { "java": "17" } } } }
```

**Build a Maven project with a profile and skip the shaded jar.**

```json
{
  "projects": {
    "maven:.": {
      "build": ["mvn -B -ntp -Prelease package -DskipTests"],
      "artifacts": ["target/*.jar", "!target/original-*.jar", "!target/*-shaded.jar"]
    }
  }
}
```

**Package a private Node.js app from a custom folder.**

```json
{
  "projects": {
    "node:apps/dashboard": {
      "package": ["tar -czf ../../_packages/node/dashboard.tar.gz -C .next/standalone ."]
    }
  }
}
```

Paths in commands are relative to the project directory. Files written to `<output-dir>/<ecosystem>/` are
collected automatically.

**Skip some example folders, but build the others.**

```json
{ "exclude": ["examples/{old,wip}/**"] }
```

Excluded folders are not entered at all, so nothing inside them can be built. To build only `examples/demo`
out of many examples, exclude the others by name, or skip their projects one by one with `"skip"`.
