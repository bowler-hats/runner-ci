#!/usr/bin/env bash
# Files of the `deploy` branch, which the Dockhand stacks follow (GUIDE.md, step 3 and section "Clock"): for each of the three
# stacks, the release compose of a published version and its `.env.example` made from the release env.example (tools/dotenv.mjs:
# every recommended value active, no secret), plus the branch's README. The runner's stack stays at the root of the branch,
# the clock's goes in clock/ and the backup's in backup/. Run by the CI in a job without any right (deploy-files); the deploy job then writes these files
# as one commit through the Git data API, without running any file of the repository. A `.env.example` is written as `env`
# (artifacts leave hidden files out); the deploy job names it `.env.example` in the branch, the stack's Additional env file in
# Dockhand (never `.env`: the organization's push rules refuse that name in a private repository, and it reads as a leaked
# secret).
# Usage: tools/deploy-files.sh <folder holding docker-compose.yml, env.example, clock-docker-compose.yml, clock-env.example, backup-docker-compose.yml, backup-env.example> <version> <output folder>
set -euo pipefail
dir=${1:?folder}; v=${2:?version}; out=${3:?output folder}
mkdir -p "$out/clock" "$out/backup"
cp "$dir/docker-compose.yml" "$out/docker-compose.yml"
node "$(dirname "$0")/dotenv.mjs" "$dir/env.example" > "$out/env"
cp "$dir/clock-docker-compose.yml" "$out/clock/docker-compose.yml"
node "$(dirname "$0")/dotenv.mjs" "$dir/clock-env.example" > "$out/clock/env"
cp "$dir/backup-docker-compose.yml" "$out/backup/docker-compose.yml"
node "$(dirname "$0")/dotenv.mjs" "$dir/backup-env.example" > "$out/backup/env"
cat > "$out/README.md" <<README
# runner-ci $v, as deployed

Written by the CI of this repository after each release. Three Dockhand stacks follow this branch (GUIDE.md): the runners, at the
root (\`docker-compose.yml\` pins both images by version and digest, \`.env.example\` holds every variable at its recommended
value, no secret: PAT_1 empty), the clock, in \`clock/\`, and the backup, in \`backup/\` (same layout: \`clock/docker-compose.yml\`
and \`clock/.env.example\`, \`backup/docker-compose.yml\` and \`backup/.env.example\`). Each stack names its \`.env.example\` as
its Additional env file in Dockhand; its own values and secrets stay in Dockhand. Never edited by hand.
README
echo "deploy files of v$v in $out"
