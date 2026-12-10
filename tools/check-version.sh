#!/usr/bin/env bash
# A pull request that brings a new version (the version CHANGELOG.md opens on, written by changie through tools/pret.sh;
# the organization's version check verifies the number itself) also closes or updates its backlog lines (handover,
# CLAUDE.md): at least one row of dev/AVANCEMENT.md changes, or moves to the archive of closed lines.
# Usage: tools/check-version.sh <base commit>
set -euo pipefail
base=${1:?base commit}
top() { git show "$1:CHANGELOG.md" 2>/dev/null | sed -nE 's/^## v([0-9]+\.[0-9]+\.[0-9]+) \([0-9]{4}-[0-9]{2}-[0-9]{2}\)[[:space:]]*$/\1/p' | head -n 1; }
before=$(top "$base"); after=$(top HEAD)
if [ "$before" = "$after" ]; then echo "Same version ($after): no backlog line required"; exit 0; fi
if ! git diff "$base"...HEAD -- dev/AVANCEMENT.md dev/AVANCEMENT-clos.md | grep -qE '^\+\| *[A-Z]+-[0-9]+ *\|'; then
  echo "MISMATCH: version $before -> $after but no backlog line of dev/AVANCEMENT.md (or moved to dev/AVANCEMENT-clos.md) changed: review every open line for this version"
  exit 1
fi
echo "Version $before -> $after, backlog updated"
