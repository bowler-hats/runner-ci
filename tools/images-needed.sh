#!/usr/bin/env bash
# Must the images be built and tested for this change? Says `no` only when every changed file is absent from the working
# tree of the `images` job, which checks out without the files that no image and no test of an image uses (sparse-checkout
# list in .github/workflows/ci.yml): a test that comes to need one of them does not find it, and fails. CHANGELOG.md is
# there for its version number only. Any doubt says `yes`: base unreadable, no change found, new or deleted file.
# Usage: tools/images-needed.sh <base> <head>   (prints yes or no, the reason on the error output)
set -uo pipefail
answer() { echo "images: $2" >&2; echo "$1"; exit 0; }
touched=$(git diff --no-renames --ignore-submodules=none --name-only "$1" "$2" 2>/dev/null) || answer yes "base unreadable, everything is played"
[ -n "$touched" ] || answer yes "no changed file found, everything is played"
while IFS= read -r f; do
  [ "$f" = CHANGELOG.md ] && continue
  [ "$(git ls-files -t -- ":(literal)$f" | cut -c1)" = S ] || answer yes "$f can change them or their tests, everything is played"
done <<<"$touched"
answer no "none of the $(wc -l <<<"$touched") changed file(s) is used by them or their tests"
