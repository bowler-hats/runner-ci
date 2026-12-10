#!/usr/bin/env bash
# Files of the `deploy` branch, which the Dockhand stack follows (GUIDE.md, step 3): the release compose of a published
# version, its `.env` made from the release env.example (tools/dotenv.mjs: every recommended value active, no secret) and the
# branch's README. Run by the CI in a job without any right (deploy-files); the deploy job then writes these three files as
# one commit through the Git data API, without running any file of the repository. The `.env` is written as `env` (artifacts
# leave hidden files out); the deploy job names it `.env` in the branch.
# Usage: tools/deploy-files.sh <folder holding docker-compose.yml and env.example> <version> <output folder>
set -euo pipefail
dir=${1:?folder}; v=${2:?version}; out=${3:?output folder}
mkdir -p "$out"
cp "$dir/docker-compose.yml" "$out/docker-compose.yml"
node "$(dirname "$0")/dotenv.mjs" "$dir/env.example" > "$out/env"
cat > "$out/README.md" <<README
# runner-ci $v, as deployed

Written by the CI of this repository after each release: \`docker-compose.yml\` pins both images by version and digest,
\`.env\` holds every variable at its recommended value (no secret: PAT_1 empty). The Dockhand stack follows this branch (GUIDE.md, step 3). Never edited by hand.
README
echo "deploy files of v$v in $out"
