#!/usr/bin/env bash
# A pull request that changes what the repository publishes (images/, docker-compose.yml, .env.example) bumps VERSION above
# the base one: each publication has its version, its tag and its CHANGELOG entry (the tests check that VERSION has its
# section and that the compose pulls the images of that version). A VERSION change also changes a backlog line.
# Usage: tools/check-version.sh <base commit>
set -euo pipefail
base=${1:?base commit}
if ! git diff --quiet "$base"...HEAD -- VERSION; then
  # A new version closes or updates its backlog lines (handover, CLAUDE.md): at least one row of dev/AVANCEMENT.md changes,
  # or moves to the archive of closed lines.
  if ! git diff "$base"...HEAD -- dev/AVANCEMENT.md dev/AVANCEMENT-clos.md | grep -qE '^\+\| *[A-Z]+-[0-9]+ *\|'; then
    echo "MISMATCH: VERSION changed but no backlog line of dev/AVANCEMENT.md (or moved to dev/AVANCEMENT-clos.md) did: review every open line for this version"
    exit 1
  fi
fi
changed=$(git diff --name-only "$base"...HEAD -- images docker-compose.yml .env.example)
[ -n "$changed" ] || { echo "Neither images nor compose changed: no new version required"; exit 0; }
before=$(git show "$base:VERSION" 2>/dev/null || echo 0.0.0); after=$(cat VERSION)
echo "Published files changed:"; printf '  %s\n' $changed
highest=$(printf '%s\n%s\n' "$before" "$after" | sort -V | tail -n 1)
if [ "$after" = "$before" ] || [ "$highest" != "$after" ]; then
  echo "MISMATCH: VERSION $after must exceed $before (base), with its section in CHANGELOG.md and the compose images at that version"
  exit 1
fi
echo "VERSION $before -> $after"
