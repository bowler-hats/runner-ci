#!/usr/bin/env bash
# Clock image: started as clock/docker-compose.yml starts it (non-root, read-only, no capability, bounded), it answers
# /healthz and shows the page that creates the GitHub App; it refuses to start without its required settings, holds no npm
# dependency, and stops on SIGTERM with exit code 0 well within Docker's grace time. No network is needed (the clock
# only calls GitHub once an App exists). Run from the repository root.
# Usage: tests/clock-image-test.sh <clock image>
set -uo pipefail
image=${1:?clock image}
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-62s expected %-6s obtained %-6s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
# What must not be in the image: a PEM private key header and a GitHub token with its body (a real key or token). The patterns of
# redact.mjs that mask them are written with a character class, never as such a literal, so that they do not match (a bare
# "github_pat_" would: it is in redact.mjs). tests/clock-image-script.test.mjs runs this very line on the sources.
leak='-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}'
name=clock-test-$$
cleanup() { docker rm -f "$name" "$name-panel" >/dev/null 2>&1 || true; docker volume rm -f "$name-data" "$name-panel" >/dev/null 2>&1 || true; }
trap cleanup EXIT
inside() { docker exec "$name" sh -c "$1" >/dev/null 2>&1 && echo yes || echo no; }

echo "== Start (hardened like the compose)"
docker volume create "$name-data" >/dev/null
docker run -d --name "$name" --user 1000:1000 --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --pids-limit 64 --memory 128m --memory-swap 128m -e CLOCK_ORG=test-org \
  -v "$name-data:/data" -p 127.0.0.1:18787:8787 \
  --health-cmd 'node /app/healthcheck.mjs' --health-interval 2s --health-timeout 4s --health-retries 3 "$image" >/dev/null
status=starting
for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo gone)
  [ "$status" = healthy ] && break
  sleep 1
done
verdict "container healthy (healthcheck.mjs asks /healthz)" healthy "$status"
verdict "/healthz answers 200" 200 "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18787/healthz)"
page=$(curl -s http://127.0.0.1:18787/)
verdict "setup page posts the manifest to the organization" yes "$(grep -q 'action="https://github.com/organizations/test-org/settings/apps/new?state=' <<<"$page" && echo yes || echo no)"
verdict "setup page carries the redirect to /callback and no script" yes "$(grep -q 'redirect_url' <<<"$page" && ! grep -qi '<script' <<<"$page" && echo yes || echo no)"
verdict "redirect_url comes from the Host header (no CLOCK_PUBLIC_URL set)" yes "$(grep -q 'http://127.0.0.1:18787/callback' <<<"$page" && echo yes || echo no)"
verdict "an invalid Host header gets 400, no page" 400 "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: bad/host' http://127.0.0.1:18787/)"
verdict "/callback with an unknown state is refused" 400 "$(curl -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:18787/callback?code=abcdef123456&state=nope')"
verdict "no status before the App exists" 404 "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18787/status.json)"

echo "== Contents"
verdict "Node 24" 24 "$(docker exec "$name" node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
verdict "runs as uid 1000" 1000 "$(docker exec "$name" id -u 2>/dev/null)"
verdict "data volume writable by that user" yes "$(inside 'touch /data/probe && rm /data/probe')"
verdict "root filesystem read-only" yes "$(inside '! touch /app/probe')"
verdict "no npm dependency (no node_modules, no package.json)" yes "$(inside 'test ! -e /app/node_modules && test ! -e /app/package.json')"
verdict "no private key or token in the image's files" yes "$(inside "! grep -rlE -e '$leak' /app")"
verdict "full time zone data (Intl: Europe/Paris, Pacific/Chatham)" "GMT+02:00 GMT+13:45" "$(docker exec "$name" node -p 'const o=(z,m)=>new Intl.DateTimeFormat("en-US",{timeZone:z,timeZoneName:"longOffset"}).formatToParts(Date.UTC(2026,m,1)).find((p)=>p.type==="timeZoneName").value;o("Europe/Paris",6)+" "+o("Pacific/Chatham",11)' 2>/dev/null)"

echo "== Refuses a start without its settings, naming the variable"
out=$(docker run --rm "$image" 2>&1); code=$?
verdict "no CLOCK_ORG: exit 1, names CLOCK_ORG" "1 yes" "$code $(grep -q 'CLOCK_ORG' <<<"$out" && echo yes || echo no)"
out=$(docker run --rm -e CLOCK_ORG=test-org -e CLOCK_GRACE=5 "$image" 2>&1); code=$?
verdict "bad CLOCK_GRACE: exit 1, names it" "1 yes" "$code $(grep -q 'CLOCK_GRACE' <<<"$out" && echo yes || echo no)"

echo "== Panel (second service of the stack, from the same image)"
panel() { # curl options
  curl -s -o /dev/null -w '%{http_code}' -H 'X-Forwarded-Proto: https' "$@"
}
docker volume create "$name-panel" >/dev/null
docker run -d --name "$name-panel" --user 1000:1000 --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --pids-limit 64 --memory 256m --memory-swap 256m -e PANEL_ORG=test-org -e PANEL_PASSWORD=a-test-password \
  -v "$name-panel:/data" -p 127.0.0.1:18789:8789 --entrypoint node \
  --health-cmd 'node /app/panel/healthcheck.mjs' --health-interval 2s --health-timeout 4s --health-retries 3 "$image" /app/panel/main.mjs >/dev/null
status=starting
for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$name-panel" 2>/dev/null || echo gone)
  [ "$status" = healthy ] && break
  sleep 1
done
verdict "panel healthy" healthy "$status"
verdict "panel: plain HTTP refused" 403 "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18789/)"
verdict "panel: the live stream needs the password" 401 "$(panel http://127.0.0.1:18789/events)"
verdict "panel: a wrong password is refused" 401 "$(panel -d password=nope http://127.0.0.1:18789/login)"
cookie=$(curl -s -D - -o /dev/null -H 'X-Forwarded-Proto: https' -d password=a-test-password http://127.0.0.1:18789/login | sed -n 's/^[Ss]et-[Cc]ookie: \([^;]*\).*/\1/p')
page=$(curl -s -H 'X-Forwarded-Proto: https' -H "Cookie: $cookie" http://127.0.0.1:18789/)
verdict "panel: with it, the page that creates its App" yes "$(grep -q 'action="https://github.com/organizations/test-org/settings/apps/new?state=' <<<"$page" && echo yes || echo no)"
verdict "panel: the App asks for no write right" no "$(grep -q '&quot;write&quot;' <<<"$page" && echo yes || echo no)"
docker stop -t 10 "$name-panel" >/dev/null
verdict "panel: stops on SIGTERM with exit code 0" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$name-panel")"

echo "== Stop"
start=$(date +%s)
docker stop -t 10 "$name" >/dev/null
elapsed=$(( $(date +%s) - start ))
verdict "stops on SIGTERM with exit code 0" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$name")"
verdict "stops within 5 seconds (not killed after the grace time)" yes "$([ "$elapsed" -le 5 ] && echo yes || echo "no (${elapsed}s)")"
[ "$failures" -eq 0 ]
