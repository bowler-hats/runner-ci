#!/usr/bin/env bash
# Replayable test of the end of a runner, on a machine with Docker >= 28 and compose: the real repo-1 service and its real
# entrypoint, with GitHub played by stop-curl.sh.
#  A. the real runner, waiting for a job: `docker compose stop` reaches it, then it is unregistered;
#  B. a job in progress (listener played by stop-listener.sh, launched by the runner's real run.sh): the stop reaches the
#     listener, which has the time to cancel and report the job; a job that nothing stops is killed in time;
#  C. the end by itself: the runner's diagnostic log reaches Docker's only when no job ran, root's environment never does,
#     and nothing a job leaves behind keeps the container alive;
#  D. the way back: the image in service still starts and stops under this compose.
# Usage: tests/stop-test.sh   (IMAGE_RUNNER=<image> to test an already built image, otherwise images/runner is built here)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
export REPO_1=test/test PAT_1="dummy-token-$RANDOM$RANDOM"
[ -n "${IMAGE_RUNNER:-}" ] || { docker build -q -t runner-ci-runner:test images/runner >/dev/null || { echo "image runner not built"; exit 2; }; IMAGE_RUNNER=runner-ci-runner:test; }
STOP_WORK=$(mktemp -d); chmod 777 "$STOP_WORK"; export IMAGE_RUNNER STOP_WORK
C=(docker compose -p test-stop --env-file .env.example -f docker-compose.yml -f tests/stop-test.yml)
trap '"${C[@]}" down -v >/dev/null 2>&1; docker rmi runner-ci-test:stop >/dev/null 2>&1; rm -rf "$STOP_WORK"' EXIT
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-72s expected %-9s obtained %-9s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
yes_no() { "$@" && echo yes || echo no; }
name=test-stop-repo-1-1
log() { docker logs $name 2>&1; }
running() { [ "$(docker inspect -f '{{.State.Running}}' $name 2>/dev/null)" = true ]; }
start() { # text to wait for in the log (empty: the end of the container)
  rm -f "$STOP_WORK"/{deleted,reported}
  "${C[@]}" rm -fs repo-1 >/dev/null 2>&1
  "${C[@]}" up -d --no-deps repo-1 >/dev/null 2>&1 || { echo "repo-1 not started"; exit 2; }
  for _ in $(seq 120); do
    if [ -n "$1" ]; then grep -qF "$1" <<<"$(log)" && return; else running || return; fi
    sleep 0.5
  done
  echo "waited 60 s for: ${1:-the end of the container}"
}
stop() { local t=$SECONDS; "${C[@]}" stop repo-1 >/dev/null 2>&1; took=$(( SECONDS - t )); echo "stopped in $took s"; log | sed 's/^/    /'; }
ended() { docker inspect -f '{{.State.ExitCode}}' $name; }
content() { cat "$STOP_WORK/$1" 2>/dev/null || echo none; }

# Registration data of a runner whose server never answers.
node -e '
  const { generateKeyPairSync } = require("node:crypto");
  const jwk = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" });
  const b64 = (name) => Buffer.from(jwk[name], "base64url").toString("base64");
  const file = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
  const server = "http://127.0.0.1:9/";
  console.log(file({
    ".runner": file({ agentId: 7, agentName: "test", poolId: 1, poolName: "Default", ephemeral: true, disableUpdate: true, serverUrl: server, gitHubUrl: "https://github.com/test/test", workFolder: "_work" }),
    ".credentials": file({ scheme: "OAuth", data: { clientId: "00000000-0000-0000-0000-000000000007", authorizationUrl: server, requireFipsCryptography: "True" } }),
    ".credentials_rsaparams": file({ d: b64("d"), dp: b64("dp"), dq: b64("dq"), exponent: b64("e"), inverseQ: b64("qi"), modulus: b64("n"), p: b64("p"), q: b64("q") }),
  }));' > "$STOP_WORK/jit"

echo "== A. The real runner, asked to stop while it waits for GitHub"
docker tag "$IMAGE_RUNNER" runner-ci-test:stop
start "Runner connect error"; stop
verdict "the runner itself is told to stop (its own word)" yes "$(yes_no grep -qx 'Exiting...' <<<"$(log)")"
verdict "registration removed" 7 "$(content deleted)"
verdict "container ended by itself, not killed by Docker" 0 "$(ended)"
verdict "its diagnostic log stays out of Docker's log" no "$(yes_no grep -qE '^\[?(RUNNER|WORKER)? ?[0-9-]+ [0-9:]+Z (INFO|WARN|ERR|VERB)' <<<"$(log)")"

export STOP_LISTENER_AT=/opt/runner-image/bin/Runner.Listener
echo "== B. A job in progress"
echo job > "$STOP_WORK/mode"; start "Running job"; stop
verdict "the stop reaches the listener" yes "$(yes_no grep -qx 'listener: stop received' <<<"$(log)")"
verdict "the listener has the time to report the job" canceled "$(content reported)"
verdict "no forced end said" no "$(yes_no grep -q 'killing it' <<<"$(log)")"
verdict "registration removed" 7 "$(content deleted)"
verdict "container ended by itself, not killed by Docker" 0 "$(ended)"
verdict "no line of the diagnostic log" no "$(yes_no grep -q 'diagnostic line' <<<"$(log)")"
echo stuck > "$STOP_WORK/mode"; start "Running job"; stop
verdict "a job that nothing stops: killed, and said" yes "$(yes_no grep -qx 'Runner still running 20 s after the stop was asked: killing it' <<<"$(log)")"
verdict "a job that nothing stops: registration removed" 7 "$(content deleted)"
verdict "a job that nothing stops: ended before Docker kills the container" 0 "$(ended)"

echo "== C. The end by itself, and what Docker's log keeps"
echo failed > "$STOP_WORK/mode"; start ""; log | sed 's/^/    /'
verdict "ended without a job: last lines of the diagnostic log" yes "$(yes_no grep -qx 'diagnostic line of the listener' <<<"$(log)")"
echo 'done' > "$STOP_WORK/mode"; start ""; log | sed 's/^/    /'
verdict "ended after a job: no line of the diagnostic log" no "$(yes_no grep -q 'diagnostic line' <<<"$(log)")"
echo link > "$STOP_WORK/mode"; start ""; log | sed 's/^/    /'
verdict "a link left to root's environment: token not printed" no "$(yes_no grep -qF "$PAT_1" <<<"$(log)")"
for i in 1 2 3; do
  echo freeze > "$STOP_WORK/mode"; start ""
  verdict "a process left by the job cannot keep the container alive ($i)" "ran ended" "$(grep -qx 'Running job: test' <<<"$(log)" && printf 'ran '; running || echo ended)"
done

echo "== D. Rollback: the runner image in service (deploy branch), under this compose"
previous=$(curl -fsS --retry 3 https://raw.githubusercontent.com/bowler-hats/runner-ci/deploy/docker-compose.yml | sed -n 's/^  image: \${IMAGE_RUNNER:-\(.*\)}$/\1/p')
echo "image in service: ${previous:-unknown}"
pulled=no
for _ in 1 2 3; do docker pull -q "$previous" >/dev/null && { pulled=yes; break; }; sleep 5; done
verdict "image in service pulled" yes $pulled
if [ $pulled = yes ]; then
  docker tag "$previous" runner-ci-test:stop
  echo job > "$STOP_WORK/mode"; start "Running job"; stop
  verdict "starts and takes a job" yes "$(yes_no grep -q 'Running job: test' <<<"$(log)")"
  verdict "registration removed at the stop" 7 "$(content deleted)"
  verdict "container ended by itself, not killed by Docker" 0 "$(ended)"
  "${C[@]}" rm -fs repo-1 >/dev/null 2>&1; docker rmi "$previous" >/dev/null 2>&1   # several GB, on a disk the next steps need
fi
echo "== $failures mismatch(es)"
[ "$failures" -eq 0 ]
