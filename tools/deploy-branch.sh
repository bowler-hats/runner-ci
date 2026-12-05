#!/usr/bin/env bash
# Writes the release compose of a published version, and a `.env` made from its env.example (tools/dotenv.mjs: every
# recommended value active, no secret), as one commit on the `deploy` branch, which the Dockhand stack follows (GUIDE.md,
# step 3); Dockhand reads that `.env` without any setting. The CI calls it only once the images are pushed and attested
# and the release exists, so the branch never names a missing image. Through the Git data API (GH_TOKEN, contents: write): no credential
# in the checkout. The branch keeps its history (fast-forward only); nothing is written when the files are unchanged.
# Usage: tools/deploy-branch.sh <folder holding docker-compose.yml and env.example> <version>
set -euo pipefail
dir=${1:?folder}; v=${2:?version}; repo=${GITHUB_REPOSITORY:?owner/repo}; branch=${DEPLOY_BRANCH:-deploy}

blob() { jq -Rs '{content: ., encoding: "utf-8"}' < "$1" | gh api "repos/$repo/git/blobs" --input - --jq .sha; }
readme=$(mktemp); env=$(mktemp); trap 'rm -f "$readme" "$env"' EXIT
node "$(dirname "$0")/dotenv.mjs" "$dir/env.example" > "$env"
cat > "$readme" <<EOF
# runner-ci $v, as deployed

Written by the CI of this repository after each release: \`docker-compose.yml\` pins both images by version and digest,
\`.env\` holds every variable at its recommended value (no secret: PAT_1 empty). The Dockhand stack follows this branch (GUIDE.md, step 3). Never edited by hand.
EOF

# Each blob in its own assignment: set -e stops the script when one fails (inside jq's arguments it would not).
c=$(blob "$dir/docker-compose.yml"); e=$(blob "$env"); r=$(blob "$readme")
for sha in "$c" "$e" "$r"; do [[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "blob not written: '$sha'" >&2; exit 1; }; done
tree=$(jq -n --arg c "$c" --arg e "$e" --arg r "$r" \
  '{tree: [{path: "docker-compose.yml", mode: "100644", type: "blob", sha: $c},
           {path: ".env", mode: "100644", type: "blob", sha: $e},
           {path: "README.md", mode: "100644", type: "blob", sha: $r}]}' |
  gh api "repos/$repo/git/trees" --input - --jq .sha)

if parent=$(gh api "repos/$repo/git/ref/heads/$branch" --jq .object.sha 2>/dev/null); then
  if [ "$(gh api "repos/$repo/git/commits/$parent" --jq .tree.sha)" = "$tree" ]; then
    echo "$branch already holds v$v: nothing to write"; exit 0
  fi
  parents=$(jq -n --arg p "$parent" '[$p]')
else
  parent=; parents='[]'
fi
commit=$(jq -n --arg m "runner-ci v$v" --arg t "$tree" --argjson p "$parents" '{message: $m, tree: $t, parents: $p}' |
  gh api "repos/$repo/git/commits" --input - --jq .sha)
if [ -n "$parent" ]; then
  gh api -X PATCH "repos/$repo/git/refs/heads/$branch" -f sha="$commit" -F force=false >/dev/null
else
  gh api "repos/$repo/git/refs" -f ref="refs/heads/$branch" -f sha="$commit" >/dev/null
fi
echo "$branch -> $commit (v$v)"
