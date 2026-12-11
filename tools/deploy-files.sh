#!/usr/bin/env bash
# Files of the `deploy` branch, which the Dockhand stacks follow (GUIDE.md, step 3 and section "Clock"): for each of the two
# stacks, the release compose of a published version and its `.env` made from the release env.example (tools/dotenv.mjs:
# every recommended value active, no secret), plus the branch's README. The runner's stack stays at the root of the branch,
# the clock's goes in clock/. Run by the CI in a job without any right (deploy-files); the deploy job then writes these files
# as one commit through the Git data API, without running any file of the repository. A `.env` is written as `env` (artifacts
# leave hidden files out); the deploy job names it `.env` in the branch.
# Usage: tools/deploy-files.sh <folder holding docker-compose.yml, env.example, clock-docker-compose.yml, clock-env.example> <version> <output folder>
set -euo pipefail
dir=${1:?folder}; v=${2:?version}; out=${3:?output folder}
mkdir -p "$out/clock"
cp "$dir/docker-compose.yml" "$out/docker-compose.yml"
node "$(dirname "$0")/dotenv.mjs" "$dir/env.example" > "$out/env"
cp "$dir/clock-docker-compose.yml" "$out/clock/docker-compose.yml"
node "$(dirname "$0")/dotenv.mjs" "$dir/clock-env.example" > "$out/clock/env"
cat > "$out/README.md" <<README
# runner-ci $v, as deployed

Written by the CI of this repository after each release. Two Dockhand stacks follow this branch (GUIDE.md): the runners, at the
root (\`docker-compose.yml\` pins both images by version and digest, \`.env\` holds every variable at its recommended value, no
secret: PAT_1 empty), and the clock, in \`clock/\` (same layout: \`clock/docker-compose.yml\`, \`clock/.env\`). Never edited by hand.
README
echo "deploy files of v$v in $out"
