#!/usr/bin/env bash
# Replayable test of the runner-ci stack (token out of reach of the jobs, and network check at startup), on a machine with
# Docker >= 28 and compose. Launches the real repo-1 service (image, entrypoint, permissions, network) with a dummy token:
#  A. real entrypoint: the startup network check passes, then GitHub refuses the dummy token and the runner does not register;
#  B. same service on standby: a job (runner user, environment given by the entrypoint) reads the token nowhere.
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
"${C[@]}" up -d egress >/dev/null 2>&1 && "${C[@]}" up -d repo-1 >/dev/null 2>&1 \
  || { echo "test stack not started"; exit 2; }
for _ in $(seq 30); do [ "$(docker inspect -f '{{.State.Running}}' test-token-repo-1-1)" = false ] && break; sleep 2; done
log=$(docker logs test-token-repo-1-1 2>&1)
echo "$log" | sed 's/^/    /'
verdict "startup network check passed" yes "$(yes_no grep -q 'Network: direct egress closed' <<<"$log")"
verdict "stop announced on refused token (repository read)" yes "$(yes_no grep -q "GitHub refuses the PAT" <<<"$log")"
verdict "registration not attempted (config.sh never run)" no "$(yes_no grep -q 'runner registration' <<<"$log")"
verdict "container stopped with failure" 1 "$(docker inspect -f '{{.State.ExitCode}}' test-token-repo-1-1)"
verdict "token absent from the log" no "$(yes_no grep -q "$PAT_1" <<<"$log")"
"${C[@]}" rm -f repo-1 >/dev/null 2>&1

echo "== B. What a job sees (same service, root PID 1 carrying the token)"
"${C[@]}" run -d --name test-token-job --entrypoint sleep repo-1 600 >/dev/null 2>&1 || { echo "service not started"; exit 2; }
trap 'docker rm -f test-token-job >/dev/null 2>&1; "${C[@]}" down -v >/dev/null 2>&1' EXIT
# as_runner: the entrypoint's own function, extracted from the image; it launches the runner, hence every job.
job() { docker exec test-token-job bash -c 'eval "$(sed -n "/^as_runner()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"; as_runner "$@"' _ "$@"; }
verdict "control: PID 1 carries the token" yes "$(yes_no docker exec test-token-job sh -c "tr '\0' '\n' </proc/1/environ | grep -q '^PAT='")"
verdict "control: as_runner extracted from the image and launched" yes "$(yes_no job true)"
verdict "uid of a job" 1001 "$(job id -u)"
verdict "control: a job's environment is readable (HOME)" yes "$(yes_no sh -c "$(declare -f job); job env | grep -qx HOME=/home/runner")"
verdict "token in a job's environment" no "$(yes_no sh -c "$(declare -f job); job env | grep -q -- '$PAT_1'")"
verdict "a job reads /proc/1/environ" no "$(yes_no job cat /proc/1/environ)"
verdict "token readable in a /proc/*/environ by a job" no \
  "$(yes_no sh -c "$(declare -f job); job sh -c 'cat /proc/[0-9]*/environ 2>/dev/null' | tr '\0' '\n' | grep -q -- '$PAT_1'")"
verdict "a job becomes root (sudo, if it exists in the image)" no "$(yes_no sh -c "$(declare -f job); [ \"\$(job sudo -n id -u 2>/dev/null)\" = 0 ]")"
verdict "job without possible escalation (NoNewPrivs)" 1 "$(job awk '/^NoNewPrivs:/ {print $2}' /proc/self/status)"
verdict "job without effective capability (CapEff)" 0000000000000000 "$(job awk '/^CapEff:/ {print $2}' /proc/self/status)"
verdict "docker exec -u runner reads /proc/1/environ" no "$(yes_no docker exec -u runner test-token-job cat /proc/1/environ)"
docker rm -f test-token-job >/dev/null 2>&1; "${C[@]}" down -v >/dev/null 2>&1

echo "== C. Counter-tests: the startup check stops a badly isolated runner"
for case in "no-isolation|the host answers on the runners network" "not-internal|route to the outside without the proxy" \
  "no-proxy|the egress proxy does not answer" "permissive-proxy|the proxy did not refuse the local network"; do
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
