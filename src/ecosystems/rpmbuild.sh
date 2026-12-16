#!/usr/bin/env bash
# Builds the binary and source RPMs of one .spec file for the `rpm` ecosystem,
# inside a container (the default) or on the runner itself.
#
#   UPB_SRC      directory the sources are taken from (Source0 is made from it)
#   UPB_SPEC     the .spec file, relative to UPB_SRC
#   UPB_OUT      where the .rpm files are copied
#   UPB_INSTALL  1: install rpm-build and the BuildRequires with dnf/yum
#   UPB_SUDO     command prefix for the package manager (e.g. "sudo")
#   UPB_NODEPS   1: skip the BuildRequires check (host without an RPM database)
#   UPB_NOCHECK  1: skip %check
#   UPB_DOWNLOAD 1: download a remote Source0 instead of making it from UPB_SRC
#   UPB_DEFINES  extra macros, one "name value" per line
#   UPB_EXCLUDE  paths under UPB_SRC left out of Source0, one per line
#   UPB_OWNER    uid:gid to give the copied files (container builds)
set -euo pipefail

spec="$UPB_SRC/$UPB_SPEC"
specdir=$(dirname "$spec")
group() { echo "::group::$*"; }
endgroup() { echo "::endgroup::"; }
die() { echo "::error::$*" >&2; exit 1; }

pm=""
if [ "${UPB_INSTALL:-0}" = 1 ]; then
  if command -v dnf >/dev/null 2>&1; then pm=dnf; elif command -v yum >/dev/null 2>&1; then pm=yum; fi
fi
sudo=${UPB_SUDO:-}

if ! command -v rpmbuild >/dev/null 2>&1 || ! command -v rpmspec >/dev/null 2>&1; then
  [ -n "$pm" ] || die "rpmbuild is not installed, and there is no dnf or yum to install it"
  group "install rpm-build"
  if [ "$pm" = dnf ]; then
    $sudo dnf -y install rpm-build tar gzip xz bzip2 'dnf-command(builddep)'
  else
    $sudo yum -y install rpm-build tar gzip xz bzip2 yum-utils
  fi
  endgroup
fi

top=$(mktemp -d "${TMPDIR:-/tmp}/upb-rpmbuild.XXXXXX")
trap 'rm -rf "$top"' EXIT
mkdir -p "$top"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS,stage}

defs=(--define "_topdir $top")
while IFS= read -r line; do
  [ -n "$line" ] && defs+=(--define "$line")
done <<<"${UPB_DEFINES:-}"

args=(-ba)
if [ "${UPB_NODEPS:-0}" = 1 ]; then
  args+=(--nodeps)
elif ! rpmbuild "${defs[@]}" --nobuild -bb "$spec" >/dev/null 2>&1; then
  if [ -n "$pm" ]; then
    group "install BuildRequires"
    if [ "$pm" = dnf ]; then
      $sudo dnf -y install 'dnf-command(builddep)' >/dev/null
      $sudo dnf -y builddep "${defs[@]:2}" "$spec"
    else
      $sudo yum-builddep -y "$spec"
    fi
    endgroup
  fi
  # Without a package manager rpmbuild below names what is missing.
fi

name=$(rpmspec "${defs[@]}" -q --srpm --qf '%{name}' "$spec")
version=$(rpmspec "${defs[@]}" -q --srpm --qf '%{version}' "$spec")
parsed=$(rpmspec "${defs[@]}" -P "$spec")
# %setup/%autosetup expand to `rm -rf '<dir>'` before unpacking: that is the
# directory Source0 has to unpack into (-n, or %{name}-%{version}).
setupdir=$(printf '%s\n' "$parsed" | sed -n '/^%prep/,/^%build/{s/^rm -rf '"'"'\([^'"'"'/]*\)'"'"'$/\1/p}' | head -n1)
setupdir=${setupdir:-$name-$version}

group "sources"
first=1
while read -r kind src; do
  base=${src##*/}
  if [ -f "$specdir/$base" ]; then
    cp "$specdir/$base" "$top/SOURCES/"
    echo "$kind: $base (from the repository)"
  elif [ "$kind" = source ] && [ "$first" = 1 ] && [ "${UPB_DOWNLOAD:-0}" != 1 ] &&
    [[ "$base" =~ \.(tar(\.(gz|xz|bz2|zst))?|tgz|tbz2|txz)$ ]]; then
    stage="$top/stage/$setupdir"
    mkdir -p "$stage"
    excludes=(--exclude-vcs)
    while IFS= read -r x; do [ -n "$x" ] && excludes+=(--exclude="./$x"); done <<<"${UPB_EXCLUDE:-}"
    tar -C "$UPB_SRC" "${excludes[@]}" -cf - . | tar -C "$stage" -xf -
    tar -C "$top/stage" -caf "$top/SOURCES/$base" "$setupdir"
    echo "$kind: $base (made from the checkout, unpacks to $setupdir/)"
  elif [[ "$src" =~ ^(https?|ftp):// ]]; then
    curl -fsSL --retry 3 -o "$top/SOURCES/$base" "${src%%#*}"
    echo "$kind: $base (downloaded)"
  else
    die "$UPB_SPEC: $kind $src is neither next to the spec nor a URL"
  fi
  [ "$kind" = source ] && first=0
done < <(printf '%s\n' "$parsed" | sed -nE 's/^(source|patch)[0-9]*[[:space:]]*:[[:space:]]*(.*[^[:space:]])[[:space:]]*$/\L\1\E \2/Ip')
endgroup

[ "${UPB_NOCHECK:-0}" = 1 ] && args+=(--nocheck)
rpmbuild "${defs[@]}" "${args[@]}" "$spec"

mkdir -p "$UPB_OUT"
while IFS= read -r -d '' f; do
  cp "$f" "$UPB_OUT/"
  [ -n "${UPB_OWNER:-}" ] && chown "$UPB_OWNER" "$UPB_OUT/${f##*/}"
done < <(find "$top/RPMS" "$top/SRPMS" -name '*.rpm' -print0)
