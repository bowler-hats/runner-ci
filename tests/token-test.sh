#!/usr/bin/env bash
# Replayable test of the runner-ci stack (token out of reach of the jobs, and network check at startup), on a machine with
# Docker >= 28 and compose. Launches the real repo-1 service (image, entrypoint, permissions, network) with a dummy token:
#  A. real entrypoint: the startup network check passes, then GitHub refuses the dummy token and the runner does not register;
#  A2. organization mode (ORG_1): the same stop, on the read of the runner group; no scope or two scopes: refused at once;
#  B. same service on standby: a job (runner user, environment given by the entrypoint) reads the token nowhere, and the
#     job duration cap (watch_job, extracted from the image) kills a job that runs too long, and a runner whose
#     registration GitHub dropped before any job.
# Usage: tests/token-test.sh   (IMAGE_RUNNER=<image> IMAGE_EGRESS=<image> to test already built images,
# otherwise images/ is built here)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
export REPO_1=test/test PAT_1="dummy-token-$RANDOM$RANDOM"
for i in runner egress; do
  var="IMAGE_${i^^}"
  if [ -z "${!var:-}" ]; then
    docker build -q -t "runner-ci-$i:test" "images/$i" >/dev/null || { echo "image $i not built"; exit 2; }
    export "$var=runner-ci-$i:test"
  fi
done
docker tag "$IMAGE_RUNNER" runner-ci-test:token
C=(docker compose -p test-token --env-file .env.example -f docker-compose.yml -f tests/token-test.yml)
trap '"${C[@]}" down -v >/dev/null 2>&1' EXIT
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-62s expected %-8s obtained %-8s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
yes_no() { "$@" && echo yes || echo no; }

echo "== A. Real entrypoint, dummy token"
"${C[@]}" up -d --no-deps egress >/dev/null 2>&1 && "${C[@]}" up -d repo-1 >/dev/null 2>&1 \
  || { echo "test stack not started"; exit 2; }
for _ in $(seq 30); do [ "$(docker inspect -f '{{.State.Running}}' test-token-repo-1-1)" = false ] && break; sleep 2; done
log=$(docker logs test-token-repo-1-1 2>&1)
echo "$log" | sed 's/^/    /'
verdict "startup network check passed" yes "$(yes_no grep -q 'Network: direct egress closed' <<<"$log")"
verdict "stop announced on refused token (repository read)" yes "$(yes_no grep -q "GitHub refuses the PAT" <<<"$log")"
verdict "no runner configuration obtained" no "$(yes_no grep -q 'just-in-time configuration received' <<<"$log")"
verdict "container stopped with failure" 1 "$(docker inspect -f '{{.State.ExitCode}}' test-token-repo-1-1)"
verdict "token absent from the log" no "$(yes_no grep -q "$PAT_1" <<<"$log")"
"${C[@]}" rm -f repo-1 >/dev/null 2>&1

echo "== A2. Organization mode, dummy token; then no scope, then two scopes"
scoped() { # REPO_1 ORG_1: starts repo-1 with that scope, waits for its stop, prints its log
  REPO_1=$1 ORG_1=$2 "${C[@]}" up -d repo-1 >/dev/null 2>&1 || { echo "repo-1 not started"; return; }
  for _ in $(seq 30); do [ "$(docker inspect -f '{{.State.Running}}' test-token-repo-1-1)" = false ] && break; sleep 2; done
  docker logs test-token-repo-1-1 2>&1; "${C[@]}" rm -f repo-1 >/dev/null 2>&1
}
log=$(scoped "" test-org); echo "$log" | sed 's/^/    /'
verdict "organization: stop announced on refused token (runner group read)" yes "$(yes_no grep -q 'runner group "Default" of organization test-org unreadable: GitHub refuses the PAT' <<<"$log")"
verdict "organization: no runner configuration obtained" no "$(yes_no grep -q 'just-in-time configuration received' <<<"$log")"
verdict "organization: token absent from the log" no "$(yes_no grep -q "$PAT_1" <<<"$log")"
log=$(scoped "" ""); echo "$log" | sed 's/^/    /'
verdict "no scope: refused before any request" yes "$(yes_no grep -q 'set exactly one of REPO_1' <<<"$log")"
log=$(scoped test/test test-org); echo "$log" | sed 's/^/    /'
verdict "two scopes: refused before any request" yes "$(yes_no grep -q 'set exactly one of REPO_1' <<<"$log")"

echo "== B. What a job sees (same service, root PID 1 carrying the token)"
"${C[@]}" run -d --name test-token-job --entrypoint sleep repo-1 600 >/dev/null 2>&1 || { echo "service not started"; exit 2; }
trap 'docker rm -f test-token-job >/dev/null 2>&1; "${C[@]}" down -v >/dev/null 2>&1' EXIT
# as_runner: the entrypoint's own function, extracted from the image; it launches the runner, hence every job.
job() { docker exec test-token-job bash -c 'eval "$(sed -n "/^as_runner()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"; as_runner "$@"' _ "$@"; }
verdict "control: PID 1 carries the token" yes "$(yes_no docker exec test-token-job sh -c "tr '\0' '\n' </proc/1/environ | grep -q '^PAT='")"
verdict "control: as_runner extracted from the image and launched" yes "$(yes_no job true)"
verdict "uid of a job" 1001 "$(job id -u)"
verdict "control: a job's environment is readable (HOME)" yes "$(yes_no sh -c "$(declare -f job); job env | grep -qx HOME=/home/runner")"
verdict "a job's environment carries CHROME (the image's Chromium)" yes "$(yes_no sh -c "$(declare -f job); job env | grep -qx CHROME=/usr/lib/chromium/chromium")"
# The browser itself, under the job's real limits (runner user, read-only root, NoNewPrivs, no capability, tmpfs).
verdict "a job launches Chromium headless through CHROME" 1 "$(job sh -c 'exec timeout 60 "$CHROME" --headless --no-sandbox --disable-gpu --user-data-dir="$(mktemp -d)" --dump-dom "data:text/html,<p>chromium-ok</p>" 2>/dev/null' | grep -c '<p>chromium-ok</p>')"
verdict "token in a job's environment" no "$(yes_no sh -c "$(declare -f job); job env | grep -q -- '$PAT_1'")"
verdict "a job reads /proc/1/environ" no "$(yes_no job cat /proc/1/environ)"
verdict "token readable in a /proc/*/environ by a job" no \
  "$(yes_no sh -c "$(declare -f job); job sh -c 'cat /proc/[0-9]*/environ 2>/dev/null' | tr '\0' '\n' | grep -q -- '$PAT_1'")"
verdict "a job becomes root (sudo, if it exists in the image)" no "$(yes_no sh -c "$(declare -f job); [ \"\$(job sudo -n id -u 2>/dev/null)\" = 0 ]")"
verdict "job without possible escalation (NoNewPrivs)" 1 "$(job awk '/^NoNewPrivs:/ {print $2}' /proc/self/status)"
verdict "job without effective capability (CapEff)" 0000000000000000 "$(job awk '/^CapEff:/ {print $2}' /proc/self/status)"
verdict "docker exec -u runner reads /proc/1/environ" no "$(yes_no docker exec -u runner test-token-job cat /proc/1/environ)"
# Job duration cap: watch_job (extracted from the image, run as root like the entrypoint) with a 3 s limit, a stand-in for
# run.sh and a process named Runner.Worker, both as the runner user.
watch=$(docker exec test-token-job bash -c '
  eval "$(sed -n "/^as_runner()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"
  eval "$(grep "^kill_runner_user()" /usr/local/bin/entrypoint.sh)"
  eval "$(sed -n "/^watch_job()/,/^}/p" /usr/local/bin/entrypoint.sh)"
  as_runner sleep 60 & main=$!
  as_runner bash -c "exec -a Runner.Worker sleep 60" & worker=$!
  sleep 1; watch_job "$main" 3 1 3600
  wait "$worker"; echo "worker exit $?"; wait "$main"; echo "main exit $?"' 2>&1)
echo "$watch" | sed 's/^/    /'
verdict "duration cap: limit announced" yes "$(yes_no grep -q 'JOB_TIMEOUT_MINUTES' <<<"$watch")"
verdict "duration cap: job process killed (SIGKILL)" yes "$(yes_no grep -qx 'worker exit 137' <<<"$watch")"
verdict "duration cap: runner process killed (SIGKILL)" yes "$(yes_no grep -qx 'main exit 137' <<<"$watch")"
# Registration dropped by GitHub while no job runs (hung listener): the API answers 404 (stand-in), the runner is stopped.
hung=$(docker exec test-token-job bash -c '
  eval "$(sed -n "/^as_runner()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"
  eval "$(grep "^kill_runner_user()" /usr/local/bin/entrypoint.sh)"
  eval "$(sed -n "/^watch_job()/,/^}/p" /usr/local/bin/entrypoint.sh)"
  api_status() { echo 404; }; base=/repos/test/test runner_id=1
  as_runner sleep 60 & main=$!
  watch_job "$main" 3600 1 2
  wait "$main"; echo "main exit $?"' 2>&1)
echo "$hung" | sed 's/^/    /'
verdict "registration gone, no job: stop announced" yes "$(yes_no grep -q 'no longer registered' <<<"$hung")"
verdict "registration gone, no job: runner killed" yes "$(yes_no grep -qx 'main exit 137' <<<"$hung")"
# End-of-life date of the runner version passed while it waits for a job (stand-in answers): stopped and removed.
old_version=$(docker exec test-token-job bash -c '
  eval "$(sed -n "/^as_runner()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"
  eval "$(grep "^kill_runner_user()" /usr/local/bin/entrypoint.sh)"
  eval "$(sed -n "/^watch_job()/,/^}/p" /usr/local/bin/entrypoint.sh)"
  api_status() { echo 200; }; eol_state() { echo "passed 2026-01-01T00:00:00Z"; }; unregister() { echo "unregister $1" >> /tmp/api-calls; }
  base=/repos/test/test runner_id=7 version=2.0.0
  as_runner sleep 60 & main=$!
  watch_job "$main" 3600 1 2
  wait "$main"; echo "main exit $?"; cat /tmp/api-calls' 2>&1)
echo "$old_version" | sed 's/^/    /'
verdict "end-of-life passed, no job: stop announced" yes "$(yes_no grep -q 'past its end-of-life date' <<<"$old_version")"
verdict "end-of-life passed, no job: runner killed" yes "$(yes_no grep -qx 'main exit 137' <<<"$old_version")"
verdict "end-of-life passed, no job: registration removed" yes "$(yes_no grep -qx 'unregister 7' <<<"$old_version")"
# Runner whose process lives but that GitHub shows offline while it waits for a job (stand-in answers): stopped at the second
# check in a row, and removed; no conclusion from a single check, nor when GitHub does not answer in between.
offline() { # ANSWERS (one per check, the last one repeated): prints the number of checks made and what happened
  docker exec test-token-job bash -c '
  eval "$(sed -n "/^as_runner()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"
  eval "$(grep "^kill_runner_user()" /usr/local/bin/entrypoint.sh)"
  eval "$(sed -n "/^watch_job()/,/^}/p" /usr/local/bin/entrypoint.sh)"
  rm -f /tmp/api-calls /tmp/checks; answers=($1)
  api() { local n; n=$(cat /tmp/checks 2>/dev/null || echo 0); echo $(( n + 1 )) > /tmp/checks; [ "${answers[n]:=online}" != none ] && echo "${answers[n]}"; }
  api_status() { echo 000; }; eol_state() { echo none; }; unregister() { echo "unregister $1" >> /tmp/api-calls; }
  base=/repos/test/test runner_id=7 version=2.0.0
  as_runner sleep 9 & main=$!
  watch_job "$main" 3600 1 1 2>&1
  wait "$main"; echo "main exit $?"; cat /tmp/api-calls 2>/dev/null; echo "checks $(cat /tmp/checks)"' _ "$1" 2>&1
}
gone=$(offline "online offline offline"); echo "$gone" | sed 's/^/    /'
verdict "offline twice in a row, no job: stop announced" yes "$(yes_no grep -q 'Runner offline on GitHub' <<<"$gone")"
verdict "offline twice in a row, no job: registration removed" yes "$(yes_no grep -qx 'unregister 7' <<<"$gone")"
verdict "offline twice in a row, no job: at the second check" "checks 3" "$(grep '^checks' <<<"$gone")"
kept=$(offline "offline online offline none offline"); echo "$kept" | sed 's/^/    /'
verdict "offline once at a time, or GitHub silent: runner kept" yes "$(yes_no grep -qx 'main exit 0' <<<"$kept")"
# Runners left offline by stopped containers (stand-in list): only the offline, idle runners of this stack are picked.
leftover=$(docker exec test-token-job bash -c '
  eval "$(sed -n "/^offline_leftovers()/,/^}/p" /usr/local/bin/entrypoint.sh)"
  api() { printf "%s\n" "11 offline false docker-o-a" "12 online false docker-o-b" "13 offline true docker-o-c" "14 offline false other-d"; }
  prefix=docker-o- base=/orgs/o
  offline_leftovers | tr "\n" ";"' 2>&1)
verdict "leftovers: offline, idle runners of this stack only" "11 docker-o-a;" "$leftover"
# Periodic sweep: deletes only the leftovers already listed at the previous pass, never its own runner.
swept=$(docker exec test-token-job bash -c '
  eval "$(sed -n "/^offline_leftovers()/,/^}/p;/^sweep_pass()/,/^}/p" /usr/local/bin/entrypoint.sh)"
  api() { printf "%s\n" "11 offline false docker-o-a" "1 offline false docker-o-y" "16 offline false docker-o-e" "17 offline false docker-o-f"; }
  unregister() { echo "unregister $1"; }
  prefix=docker-o- base=/orgs/o runner_id=16 seen=$(printf "%s\n" "111 docker-o-z" "16 docker-o-e" "1 docker-o-y")
  sweep_pass; echo "$seen" | tr "\n" ","' 2>&1 | tr "\n" ";")
verdict "sweep: leftovers seen at two passes, never its own runner" "unregister 1;11 docker-o-a,1 docker-o-y,16 docker-o-e,17 docker-o-f," "$swept"
docker rm -f test-token-job >/dev/null 2>&1; "${C[@]}" down -v >/dev/null 2>&1

echo "== C. Counter-tests: the startup check stops a badly isolated runner"
for case in "no-isolation|the host answers on the runners network" "not-internal|route to the outside without the proxy" \
  "no-proxy|the egress proxy does not answer" "permissive-proxy|the proxy did not refuse the local network" \
  "home-open-proxy|the proxy does not refuse a public address that leads back"; do
  overlay=${case%%|*}; expected=${case#*|}
  "${C[@]}" -f "tests/$overlay.yml" up -d egress repo-1 >/dev/null 2>&1 || { echo "stack $overlay not started"; exit 2; }
  for _ in $(seq 30); do [ "$(docker inspect -f '{{.State.Running}}' test-token-repo-1-1)" = false ] && break; sleep 2; done
  log=$(docker logs test-token-repo-1-1 2>&1); echo "$log" | sed 's/^/    /'
  verdict "$overlay: stop announced" yes "$(yes_no grep -qF "MISMATCH network: $expected" <<<"$log")"
  verdict "$overlay: token never requested" no "$(yes_no grep -q 'error: 401' <<<"$log")"
  "${C[@]}" -f "tests/$overlay.yml" down -v >/dev/null 2>&1
done
echo "== $failures mismatch(es)"
[ "$failures" -eq 0 ]
