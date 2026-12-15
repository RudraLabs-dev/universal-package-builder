# Releasing

Users pick a version with the ref they write after `@` (see [Versions](README.md#versions)).
Each release therefore has two tags:

- an exact one, `vMAJOR.MINOR.PATCH`, which is never moved;
- the floating major, `vMAJOR`, which [`release.yml`](.github/workflows/release.yml) moves to the
  highest stable release of that major.

Branches:

- `main` carries the newest major;
- `releases/vN` carries an older major `N` once a newer one exists.

## Release from main (the usual case)

Either push a tag:

```bash
git switch main && git pull
git tag -a v1.3.0 -m "v1.3.0"
git push origin v1.3.0
```

or, without a clone: **Actions → Release → Run workflow**, keep the branch on `main`, enter `1.3.0`.
That releases the newest commit of the branch, and GitHub creates the tag `v1.3.0` once CI has passed.

Either way, **Release**:

1. **Plan:** checks that the tag is `vX.Y.Z` (or `vX.Y.Z-pre`) and that its commit is on `main`
   or `releases/vX`. Tags for an older major are refused on `main`.
2. **CI:** runs the whole of [`ci.yml`](.github/workflows/ci.yml) on the tagged commit.
3. **Publish:** creates the GitHub release with generated notes, starting from the previous
   release of the same major. It then moves `v1` to the tag if this is the highest `v1.x.y`.
   It marks the release "Latest" only if it is the highest stable release of all.

If CI fails, nothing is published and `v1` stays where it was. Fix the cause and release again:
with **Run workflow** there is no tag to clean up, and after a pushed tag you delete it first
(`git push origin :refs/tags/v1.3.0`). For a flaky job, re-run the failed jobs
instead; Publish follows once they pass.

Version numbers:

- **patch** for fixes;
- **minor** for anything new that leaves existing workflows building the same packages;
- **major** for anything listed as breaking in the README.

## Release notes

The release body is generated from the commits and pull requests since the previous release of the
same major. To put your own text above it, commit `.github/release-notes/vX.Y.Z.md` before tagging.
Prereleases of that version (`vX.Y.Z-rc.1`) use the same file.

## Prereleases

Tag `v2.0.0-rc.1`. You get a release marked as prerelease, and no tag moves. Users can try it with
`@v2.0.0-rc.1`.

## Starting a new major

Before the first breaking change lands on `main`, freeze the old line on its own branch:

```bash
git switch main && git pull
git push origin "$(git rev-parse v1^{commit})":refs/heads/releases/v1
```

Then:

1. Land the breaking changes on `main`.
2. Optionally tag `v2.0.0-rc.1`.
3. Tag `v2.0.0`. This creates `v2`, and v2.0.0 becomes Latest.

`v1` stays exactly where it was.

Also, in the same release:

- update the `@v1` references in `README.md` and `examples/`;
- say in the release notes what users have to change.

## Fixing an older major

```bash
git switch releases/v1 && git pull
git cherry-pick -x <commit from main>      # or open a PR against releases/v1
git push origin releases/v1                # CI runs on releases/** branches
git tag -a v1.4.1 -m "v1.4.1" && git push origin v1.4.1
```

After this, `v1` moves to v1.4.1, and v2.x stays Latest.

## One-time repository settings

- **Tag rulesets:** if a ruleset protects `v*` tags from updates, let GitHub Actions bypass it.
  Otherwise the major tag cannot move.
- **Immutable releases:** consider turning them on. They lock the exact tags and assets of published
  releases. The floating `vN` tags are not releases, so they can still move.
- **Branch protection:** protect `releases/**` like `main`.
- **Marketplace:** to list the action in the GitHub Marketplace, edit a release once in the GitHub UI
  and tick **Publish this Action to the GitHub Marketplace**.
