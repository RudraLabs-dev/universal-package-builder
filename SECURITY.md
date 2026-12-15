# Security policy

## Supported versions

| Version | Supported |
|---|---|
| `v1` (latest `v1.x.y`) | ✅ |

When a new major version comes out, the previous major keeps receiving security fixes on its
`releases/vN` branch for a transition period announced in the new major's release notes
(see [RELEASING.md](RELEASING.md)).

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Report it privately through GitHub: on this repository's **Security** tab, choose
**Report a vulnerability**. If that is not available, email **developers@rudralabs.dev** with
"SECURITY" in the subject.

Please include the version (`@v1.x.y` or commit), the workflow snippet, and what an attacker can
achieve. We aim to acknowledge reports within 5 working days and to share a fix or mitigation
plan for confirmed issues within 30 days. We are happy to credit you in the release notes.

## Scope

In scope: the action's own code (`action.yml`, `src/`), how it handles inputs, outputs, files and
tokens, and the third-party actions it pins.

Out of scope: the fact that the action runs the build scripts of the repository it builds. That is
its purpose; see [Security in the README](README.md#security) for how to use it safely with untrusted code.
