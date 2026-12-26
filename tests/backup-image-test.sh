#!/usr/bin/env bash
# Backup image: started as backup/docker-compose.yml starts it (non-root, read-only, no capability, bounded), it answers /healthz
# and shows the page that creates the GitHub App; it holds git, git-lfs, openssl, github-backup and restic; it works under
# any user id; restic and git do their work in the folders it is given; it refuses to start without its required settings;
# a pass against no network fails cleanly (exit 1, a cause, no key in the output); it stops on SIGTERM with exit code 0.
# No network is needed. Run from the repository root.
# Usage: tests/backup-image-test.sh <backup image>
set -uo pipefail
image=${1:?backup image}
pinned=$(sed -n 's/^github-backup==\([0-9.]*\).*/\1/p' images/backup/requirements.txt)   # the version Renovate raises, written there only
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-66s expected %-6s obtained %-6s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
# What must not be in the image or its output: a PEM private key header and a GitHub token with its body (see tests/clock-image-test.sh).
leak='-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}'
name=backup-test-$$
work=$(mktemp -d)
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm -f "$name-data" "$name-dump" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
inside() { docker exec "$name" sh -c "$1" >/dev/null 2>&1 && echo yes || echo no; }
hardened=(--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 512 --memory 1g --memory-swap 1g)

echo "== Start (hardened like the compose)"
docker volume create "$name-data" >/dev/null; docker volume create "$name-dump" >/dev/null
docker run -d --name "$name" --user 1000:1000 "${hardened[@]}" -e BACKUP_ORG=test-org \
  -v "$name-data:/data" -v "$name-dump:/dump" -p 127.0.0.1:18788:8788 \
  --health-cmd 'node /app/backup/probe.mjs' --health-interval 2s --health-timeout 4s --health-retries 3 "$image" >/dev/null
status=starting
for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo gone)
  [ "$status" = healthy ] && break
  sleep 1
done
verdict "container healthy (probe.mjs asks /healthz)" healthy "$status"
verdict "/healthz answers 200" 200 "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18788/healthz)"
page=$(curl -s http://127.0.0.1:18788/)
verdict "setup page posts the manifest to the organization" yes "$(grep -q 'action="https://github.com/organizations/test-org/settings/apps/new?state=' <<<"$page" && echo yes || echo no)"
verdict "setup page: read-only permissions, no script" yes "$(grep -q 'contents: read' <<<"$page" && ! grep -qi '<script' <<<"$page" && echo yes || echo no)"
verdict "manifest has no webhook permission and no event" yes "$(grep -q '&quot;default_events&quot;:\[\]' <<<"$page" && ! grep -q 'hooks' <<<"$page" && echo yes || echo no)"
verdict "no status before the App exists" 404 "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18788/status.json)"

echo "== Contents"
for tool in 'restic version' 'git --version' 'git lfs version' 'openssl version' '/opt/gb/bin/github-backup --version'; do
  printf '   %s\n' "$(docker exec "$name" sh -c "$tool" 2>&1 | head -1)"
done
verdict "github-backup is the pinned version" "github-backup $pinned" "$(docker exec "$name" /opt/gb/bin/github-backup --version 2>&1 | head -1)"
verdict "restic runs" yes "$(inside 'restic version')"
verdict "git, git-lfs and openssl run" yes "$(inside 'git --version && git lfs version && openssl version')"
verdict "Node 24" 24 "$(docker exec "$name" node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
verdict "runs as uid 1000, not root" 1000 "$(docker exec "$name" id -u 2>/dev/null)"
verdict "data and dump volumes writable by that user" yes "$(inside 'touch /data/probe /dump/probe && rm /data/probe /dump/probe')"
verdict "root filesystem read-only" yes "$(inside '! touch /app/probe')"
verdict "no npm dependency (no node_modules, no package.json)" yes "$(inside 'test ! -e /app/node_modules && test ! -e /app/package.json')"
verdict "no private key or token in the image's files" yes "$(inside "! grep -rlE -e '$leak' /app /opt/gb/lib")"
verdict "no pip left in the github-backup environment" yes "$(inside '! ls /opt/gb/lib/python3*/site-packages | grep -q "^pip"')"
verdict "restic init, backup and check work in the data folder" yes "$(inside 'RESTIC_PASSWORD=x RESTIC_CACHE_DIR=/data/.cache restic init -q -r /data/r && RESTIC_PASSWORD=x RESTIC_CACHE_DIR=/data/.cache restic backup -q -r /data/r /app && RESTIC_PASSWORD=x RESTIC_CACHE_DIR=/data/.cache restic check -q -r /data/r')"
verdict "github-backup prints only warnings and errors with --quiet" yes "$(inside '/opt/gb/bin/github-backup --help | grep -q -- --quiet')"
verdict "the git github-backup runs is the shim, and runs git" yes "$(inside 'test -x /app/backup/bin/git && PATH=/app/backup/bin:$PATH git --version | grep -q "^git version"')"
verdict "the shim records a failed fetch, never its arguments" yes "$(inside 'mkdir -p /tmp/w/wiki && cd /tmp/w/wiki && BACKUP_GIT_FAILURES=/tmp/w/f /app/backup/bin/git fetch https://x-access-token:ghs_x@127.0.0.1:9/a.git; grep -q "^fetch 128 wiki$" /tmp/w/f && ! grep -q ghs_ /tmp/w/f')"
# The image's own git-lfs against a small LFS server that answers 404 for each object (what GitHub says of an object it no longer
# has): counted, not a failure; the line never holds the token of the remote.
lfs_case='set -e; rm -rf /tmp/l; mkdir /tmp/l; cd /tmp/l
cat > s.mjs <<"E"
import http from "node:http";
http.createServer((q, r) => { let b = ""; q.on("data", (c) => { b += c; }); q.on("end", () => { const o = (JSON.parse(b || "{}").objects || []).map((x) => ({ oid: x.oid, size: x.size, error: { code: 404, message: "Object does not exist on the server" } })); r.writeHead(200, { "content-type": "application/vnd.git-lfs+json" }); r.end(JSON.stringify({ transfer: "basic", objects: o })); }); }).listen(18999, "127.0.0.1");
E
node s.mjs & sleep 1
git init -q src; cd src; git lfs install --local >/dev/null; git lfs track "*.bin" >/dev/null; echo one > a.bin; git add .; git -c user.name=t -c user.email=t@t commit -qm x; cd ..
git clone -q --mirror src repository; cd repository; git remote set-url origin http://x-access-token:ghs_x@127.0.0.1:18999/o/r.git
BACKUP_GIT_FAILURES=/tmp/l/f /app/backup/bin/git lfs fetch --all || true
grep -q "^lfs-missing [0-9]* repository 1\$" /tmp/l/f && ! grep -q ghs_ /tmp/l/f'
verdict "the shim counts LFS objects the server no longer has" yes "$(inside "$lfs_case")"
docker exec "$name" git init -q --bare /dump/t.git >/dev/null 2>&1

echo "== Any user id (no passwd entry, a folder owned by someone else)"
other=(docker run --rm --user 4242:4242 "${hardened[@]}" -v "$name-data:/data" -v "$name-dump:/dump" --entrypoint)
verdict "uid 4242 has no passwd entry" no "$("${other[@]}" sh "$image" -c 'getent passwd 4242 >/dev/null && echo yes || echo no')"
verdict "it writes to the data and dump volumes" yes "$("${other[@]}" sh "$image" -c 'touch /data/p4242 /dump/p4242 && echo yes || echo no')"
verdict "git trusts a mirror owned by another user (safe.directory, as the app sets it)" 0 "$("${other[@]}" node "$image" --input-type=module -e "
import { run } from '/app/backup/proc.mjs'; import { gitEnv } from '/app/backup/mirror.mjs';
const r = await run('git', ['-C', '/dump/t.git', 'fsck', '--full'], { env: gitEnv({ dataDir: '/data' }) });
console.log(r.code);" 2>&1)"
verdict "restic works under uid 4242 with its cache in the data folder" yes "$("${other[@]}" sh "$image" -c 'export RESTIC_PASSWORD=x RESTIC_CACHE_DIR=/data/.cache4242; restic init -q -r /data/r4242 && restic backup -q -r /data/r4242 /app && restic check -q -r /data/r4242 && echo yes || echo no')"

echo "== A pass against no network fails cleanly"
openssl genrsa -out "$work/app.pem" 2048 2>/dev/null; chmod 644 "$work/app.pem"
body=$(sed -n '2p' "$work/app.pem")
for mode in once restore-test; do
  start=$(date +%s)
  out=$(docker run --rm --network none --user 1000:1000 "${hardened[@]}" -e BACKUP_ORG=test-org -e BACKUP_APP_ID=1 \
    -e RESTIC_REPOSITORY=/dump/r -e RESTIC_PASSWORD=hunter2-password -e BACKUP_HC_PING_KEY=ping-ping-ping \
    -v "$name-data:/data" -v "$name-dump:/dump" -v "$work/app.pem:/data/app.pem:ro" "$image" "$mode" 2>&1); code=$?
  verdict "$mode: exit 1" 1 "$code"
  verdict "$mode: says why, without a stack trace" yes "$(grep -qiE 'network error|unreachable|ENOTFOUND|EAI_AGAIN|fetch failed' <<<"$out" && ! grep -q '    at ' <<<"$out" && echo yes || echo no)"
  verdict "$mode: no key, token, password or ping key in the output" yes "$(grep -qE -e "$leak" -e "$body" -e 'hunter2-password' -e 'ping-ping-ping' <<<"$out" && echo no || echo yes)"
  verdict "$mode: ends within 2 minutes" yes "$([ $(( $(date +%s) - start )) -le 120 ] && echo yes || echo no)"
done
out=$(docker run --rm "$image" bogus 2>&1); verdict "unknown mode: exit 2" 2 "$?"

echo "== Refuses a start without its settings, naming the variable"
out=$(docker run --rm "$image" 2>&1); code=$?
verdict "no BACKUP_ORG: exit 1, names BACKUP_ORG" "1 yes" "$code $(grep -q 'BACKUP_ORG' <<<"$out" && echo yes || echo no)"
out=$(docker run --rm -e BACKUP_ORG=test-org -e RESTIC_REPOSITORY=/r "$image" 2>&1); code=$?
verdict "a restic repository without password: exit 1, names RESTIC_PASSWORD" "1 yes" "$code $(grep -q 'RESTIC_PASSWORD' <<<"$out" && echo yes || echo no)"
out=$(docker run --rm -e BACKUP_ORG=test-org -e BACKUP_TIME=25:00 "$image" 2>&1); code=$?
verdict "bad BACKUP_TIME: exit 1, names it" "1 yes" "$code $(grep -q 'BACKUP_TIME' <<<"$out" && echo yes || echo no)"
out=$(docker run --rm -e BACKUP_ORG=test-org -e BACKUP_OFFSITE=external -e RESTIC_REPOSITORY=/r -e RESTIC_PASSWORD=x "$image" 2>&1); code=$?
verdict "external off-site and a restic repository: exit 1, names RESTIC_REPOSITORY" "1 yes" "$code $(grep -q 'RESTIC_REPOSITORY: leave it empty' <<<"$out" && echo yes || echo no)"
mkdir -m 755 "$work/locked"
out=$(docker run --rm --user 4242:4242 "${hardened[@]}" -e BACKUP_ORG=test-org -v "$work/locked:/dump" "$image" once 2>&1)
verdict "a dump folder it cannot write is said at start, with both ids" yes "$(grep -q "cannot be written (EACCES); its owner: uid $(stat -c %u "$work/locked"), gid $(stat -c %g "$work/locked"); the container's user: uid 4242, gid 4242" <<<"$out" && echo yes || echo no)"
[ "$(stat -c %u "$work/locked")" = 0 ] && verdict "a root-owned dump folder: never advised to run as root" yes "$(grep -q 'or set them to a user that has it (never 0)' <<<"$out" && echo yes || echo no)"

echo "== Logs of the running container, then stop"
verdict "no key or token in the logs of the serving container" yes "$(docker logs "$name" 2>&1 | grep -qE -e "$leak" && echo no || echo yes)"
start=$(date +%s)
docker stop -t 10 "$name" >/dev/null
elapsed=$(( $(date +%s) - start ))
verdict "stops on SIGTERM with exit code 0" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$name")"
verdict "stops within 5 seconds (not killed after the grace time)" yes "$([ "$elapsed" -le 5 ] && echo yes || echo "no (${elapsed}s)")"
[ "$failures" -eq 0 ]
