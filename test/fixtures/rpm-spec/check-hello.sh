#!/bin/sh
# Test run by %check: the script must greet the name it is given.
set -eu
out=$(sh "$1" RPM)
[ "$out" = "Hello, RPM!" ] || { echo "unexpected output: $out" >&2; exit 1; }
echo "ok - hello-rpm greets by name"
