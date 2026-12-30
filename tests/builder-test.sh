#!/usr/bin/env bash
# Replayable test of the builder stack, on a machine with Docker >= 28, compose and /dev/kvm. The real service (image,
# permissions, network, volume) with a dummy token:
#  A. real entrypoint: the startup network check passes, then GitHub refuses the dummy token: nothing is registered;
#  B. a virtual machine started by the service's own command, with tests/builder-trial.sh as its job: Docker work, isolation,
#     and, seen from the host, what runs with which rights and what reaches the disk;
#  C. the runner itself in the machine (an empty configuration, which it refuses), the machine's own power-off, the time of a
#     cycle, and a stop on request;
#  D. watch_vm, extracted from the image: the machine is stopped past the job's cap, once the job is over, when the registration
#     is gone, and when the runner stays offline.
# Usage: tests/builder-test.sh   (IMAGE_BUILDER=<image> IMAGE_EGRESS=<image> to test already built images)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
export BUILDER_REPO=test/test BUILDER_PAT="dummy-token-$RANDOM$RANDOM"
[ -n "${IMAGE_BUILDER:-}" ] || { docker build -q -t runner-ci-builder:test -f images/builder/Dockerfile images >/dev/null || exit 2; export IMAGE_BUILDER=runner-ci-builder:test; }
[ -n "${IMAGE_EGRESS:-}" ] || { docker build -q -t runner-ci-egress:test images/egress >/dev/null || exit 2; export IMAGE_EGRESS=runner-ci-egress:test; }
[ -c /dev/kvm ] || { echo "no /dev/kvm on this machine"; exit 2; }
C=(docker compose -p test-builder -f builder/docker-compose.yml -f tests/compose-builder-test.yml)
work=$(mktemp -d); chmod 755 "$work"
trap 'kill "${host_server:-}" 2>/dev/null; docker rm -f test-builder-vm >/dev/null 2>&1; "${C[@]}" down -v >/dev/null 2>&1; rm -rf "$work"' EXIT
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-68s expected %-8s obtained %-8s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
yes_no() { "$@" && echo yes || echo no; }
running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ]; }
end_of() { if running "$1"; then echo running; else docker inspect -f '{{.State.ExitCode}}' "$1"; fi; }
# The entrypoint's own function that starts a machine, extracted from the image.
AS_VM='eval "$(sed -n "/^as_vm()/,/; }\$/p" /usr/local/bin/entrypoint.sh)"'
OPTS=()
vm() { # command run after the function's definition ; further docker options in OPTS
  docker rm -f test-builder-vm >/dev/null 2>&1
  "${C[@]}" run -d --name test-builder-vm "${OPTS[@]}" --entrypoint bash builder -c "$AS_VM; $1" >/dev/null 2>&1 || { echo "service not started"; exit 2; }
}

echo "== A. Real entrypoint, dummy token"
{ "${C[@]}" up -d --no-deps egress lan && "${C[@]}" up -d builder; } >/dev/null 2>&1 || { echo "test stack not started"; exit 2; }
for _ in $(seq 30); do running test-builder-builder-1 || break; sleep 2; done
log=$(docker logs test-builder-builder-1 2>&1); echo "$log" | sed 's/^/    /'
verdict "startup network check passed" yes "$(yes_no grep -q 'Network: direct egress closed' <<<"$log")"
verdict "stop announced on refused token" yes "$(yes_no grep -q 'GitHub refuses the PAT' <<<"$log")"
verdict "no runner configuration obtained" no "$(yes_no grep -q 'just-in-time configuration received' <<<"$log")"
verdict "token absent from the log" no "$(yes_no grep -q "$BUILDER_PAT" <<<"$log")"
log=$(docker run --rm -e GH_REPO=test/test -e PAT=x "$IMAGE_BUILDER" 2>&1)
verdict "without /dev/kvm: refused, and said" yes "$(yes_no grep -q '^/dev/kvm missing' <<<"$log")"
log=$(BUILDER_NAME_SERVERS=https://192.168.1.53/dns-query "${C[@]}" run --rm builder 2>&1)
verdict "DNS server on a private address: refused, and said" yes "$(yes_no grep -q 'private address refused' <<<"$log")"

echo "== B. A machine doing Docker work"
lan=$(docker inspect test-builder-lan-1 -f '{{(index .NetworkSettings.Networks "test-builder_egress").IPAddress}}')
verdict "control: the local network's machine answers an ordinary container" yes "$(yes_no docker run --rm --network test-builder_egress nginx:1.31.6-alpine wget -qO /dev/null -T 5 "http://$lan/")"
host=$(docker network inspect test-builder_egress -f '{{(index .IPAM.Config 0).Gateway}}')
mkdir "$work/www"; python3 -I -m http.server 18080 --bind "$host" --directory "$work/www" >/dev/null 2>&1 & host_server=$!
sleep 1
verdict "control: the host answers an ordinary container" yes "$(yes_no docker run --rm --network test-builder_egress nginx:1.31.6-alpine wget -qO /dev/null -T 5 "http://$host:18080/")"
verdict "control: a public SSH server answers this machine" yes "$(yes_no timeout 8 bash -c 'exec 3<>/dev/tcp/140.82.121.4/22 && read -t 5 -r line <&3')"
{ printf 'LAN=%s HOST=%s\n' "$lan" "$host"; cat tests/builder-trial.sh; } > "$work/trial.sh"; chmod 644 "$work/trial.sh"
OPTS=(-v "$work/trial.sh:/trial.sh:ro" -e ALLOWED_ACTORS=allowed-login)
vm 'as_vm env VM_TRIAL=/trial.sh /usr/local/bin/vm.sh <<<unused'
OPTS=()
seen="" listening=unread left=unread qemu="" status="" files="" size=0 trace=unread
for _ in $(seq "${TRIAL_SECONDS:-600}"); do
  log=$(docker logs test-builder-vm 2>&1)
  if [ -z "$seen" ] && grep -q 'TRIAL-WAIT proxy' <<<"$log"; then
    seen=yes
    # Seen from the host, while the job runs.
    left=$(docker exec -u runner test-builder-vm ls -A /overlay 2>&1)
    # What another container of the same network could connect to: TCP sockets listening elsewhere than on the container's
    # own loopback (addresses in /proc are little-endian: 7F last), then on it (Docker's names aside).
    sockets=$(docker exec test-builder-vm awk 'FNR > 1 && $4 == "0A" {print $2}' /proc/net/tcp /proc/net/tcp6)
    listening="$(grep -vc '^......7F:' <<<"$sockets") $(grep '^......7F:' <<<"$sockets" | grep -v '^0B00007F:' | sort -u | xargs)"
    qemu=$(docker top test-builder-vm -eo pid,uid,args | awk '/qemu-system-x86_64/ {print $1, $2; exit}')
    status=$(cat "/proc/${qemu% *}/status")
    files=$(docker exec -u runner test-builder-vm bash -c 'for f in /proc/[0-9]*/fd/*; do t=$(readlink "$f" 2>/dev/null) || continue; case "$t" in /overlay/*deleted*) echo "$f"; break ;; esac; done')
    size=$(docker exec -u runner test-builder-vm stat -L -c %b "${files:-/none}" 2>/dev/null)
    trace=$(docker exec -u runner test-builder-vm bash -c "grep -qa runner-ci-trace-of-a-job '${files:-/none}'; echo \$?")
    "${C[@]}" up -d --force-recreate --no-deps egress >/dev/null 2>&1
  fi
  running test-builder-vm || break
  sleep 1
done
log=$(docker logs test-builder-vm 2>&1 | tr -d '\r')
sed -n '/system ready/p;/TRIAL/p;/^builder: /p' <<<"$log" | sed 's/^/    /'
got() { sed -nE "s/.*TRIAL $1=(.*)/\1/p" <<<"$log" | head -n 1; }
verdict "the machine powered itself off after the job" 0 "$(end_of test-builder-vm)"
while read -r name want label; do verdict "$label" "$want" "$(got "$name")"; done <<'CASES'
uid 1001 the job runs as the runner user
root 0 the job can be root in its machine (sudo)
virtualization_flags 0 no nested virtualization offered (vmx, svm)
kvm no no /dev/kvm in the machine
internet 200 public Internet over HTTPS, without any setting
name_servers yes the DNS servers chosen at start reach the service
plain_http 200 public Internet over HTTP
lan 000 local network: refused
lan_root 000 local network, as root: refused
lan_through_proxy 403 local network through the proxy: refused by it
host 000 the host: refused
host_root 000 the host, as root: refused
host_through_proxy 403 the host through the proxy: refused by it
metadata_through_proxy 403 link-local address through the proxy: refused by it
public_ssh no public port 22: closed
docker_build yes docker build
docker_run x86_64 docker run
docker_build_apt yes docker build with apt over plain HTTP
container_internet yes Internet from a container of the job
container_lan no local network from a container of the job: refused
buildx yes buildx builder in a container
emulation yes arm64 emulation installed
buildx_two_platforms yes build for amd64 and arm64, with SBOM and provenance
push_unchanged yes-same that image pushed to a registry, digest unchanged
compose yes compose, with an internal network
wireguard yes WireGuard interface
npm yes npm install
pip yes venv and pip install
git yes git over HTTPS
tool_jq yes jq
tool_curl yes curl
tool_openssl yes openssl
tool_unzip yes unzip
tool_zstd yes zstd
tool_gh yes the GitHub command line
hook_private yes control: job-started hook, private repository and allowed login accepted
hook_public no job-started hook: a public repository refused
hook_other_actor no job-started hook: a login outside ALLOWED_ACTORS refused
job_folder_on_disk ext2/ext3 control: the job's folder is on the machine's disk
internet_after_proxy_change yes-200 proxy recreated: cut, then back by itself
failed_units 0 no failed service in the machine
CASES
verdict "another container: nothing to connect to (0), the relay on loopback only" "0 0100007F:0C38" "$listening"
verdict "no DNS server left out at the start" 0 "$(grep -c 'name servers that do not answer' <<<"$log")"
verdict "console: the job's start and result, as fixed texts" 2 "$(grep -cxE 'builder: (Running job|completed with result: Succeeded)' <<<"$log")"
verdict "console: nothing else of a job in Docker's log" no "$(yes_no grep -q console-trace <<<"$log")"
verdict "host: QEMU runs as uid 1001" 1001 "${qemu#* }"
verdict "host: QEMU without capability" 0000000000000000 "$(awk '/^CapEff:/ {print $2}' <<<"$status")"
verdict "host: QEMU without possible escalation (NoNewPrivs)" 1 "$(awk '/^NoNewPrivs:/ {print $2}' <<<"$status")"
verdict "host: QEMU's system calls filtered (seccomp)" 2 "$(awk '/^Seccomp:/ {print $2}' <<<"$status")"
verdict "host: no file name left in the volume during the job" "" "$left"
verdict "control: the machine's writes are in the unnamed file" yes "$(yes_no test "${size:-0}" -gt 20000)"
verdict "host: the job's text is not readable in that file" 1 "$trace"

echo "== C. The runner in the machine, and its end"
began=$(date +%s%N)
OPTS=(-e NAME_SERVERS=https://1.1.1.1/dns-query,https://192.0.2.1/dns-query)   # the second: an address that the proxy refuses
vm 'as_vm /usr/local/bin/vm.sh <<<e30='
OPTS=()
for _ in $(seq 240); do running test-builder-vm || break; sleep 0.5; done
ended=$(date +%s%N); log=$(docker logs test-builder-vm 2>&1 | tr -d '\r')
grep -aE 'system ready|Not configured' <<<"$log" | sed 's/^/    /'
verdict "the runner starts in the machine and refuses an empty configuration" yes "$(yes_no grep -qa 'Not configured' <<<"$log")"
verdict "DNS servers given: the one that does not answer is named in the log" yes "$(yes_no grep -qaF 'builder: name servers that do not answer: https://192.0.2.1/dns-query' <<<"$log")"
verdict "the machine powers itself off when the runner ends" 0 "$(end_of test-builder-vm)"
echo "    cycle: $(( (ended - began) / 1000000 )) ms from the container's start to its end, runner started and stopped (information)"
vm 'as_vm /usr/local/bin/vm.sh <<<e30='
up=no
for _ in $(seq 100); do docker top test-builder-vm 2>/dev/null | grep -q qemu-system && { up=yes; break; }; sleep 0.1; done
verdict "control: a machine runs when the stop is asked" yes "$up"
began=$SECONDS; docker stop -t 25 test-builder-vm >/dev/null 2>&1
verdict "stop on request: the machine ends well before the grace time" yes "$(yes_no test $(( SECONDS - began )) -lt 10)"

echo "== D. watch_vm: a stand-in machine (sleep), GitHub's answers played"
watch() { # label expected-text seconds-cap offline-seconds answers...
  local label=$1 text=$2 cap=$3 offline=$4 out; shift 4
  # shellcheck disable=SC2016 # expanded in the container
  out=$(docker run --rm --entrypoint bash "$IMAGE_BUILDER" -c '
    eval "$(grep "^kill_runner_user()" /usr/local/bin/entrypoint.sh)"
    eval "$(sed -n "/^watch_vm()/,/^}/p" /usr/local/bin/entrypoint.sh)"
    cap=$1 offline=$2; shift 2; printf "%s\n" "$@" > /tmp/answers; echo 0 > /tmp/n
    api() { local n a; n=$(( $(cat /tmp/n) + 1 )); echo "$n" > /tmp/n; a=$(sed -n "${n}p" /tmp/answers); [ -n "$a" ] || a=$(tail -n 1 /tmp/answers); case "$a" in gone|mute) echo "$a" > /tmp/state; return 1 ;; esac; echo "$a"; }
    api_status() { [ "$(cat /tmp/state)" = gone ] && echo 404 || echo 000; }
    eol_state() { echo none; }; unregister() { echo "unregister $1 ($2)"; }
    base=/repos/o/r runner_id=7 version=2.0.0
    setpriv --reuid=runner --regid=runner --clear-groups -- sleep 12 & main=$!
    watch_vm "$main" "$cap" 1 "$offline" 3600
    wait "$main"; echo "main exit $?"' _ "$cap" "$offline" "$@" 2>&1)
  echo "$out" | sed 's/^/    /'
  verdict "$label" yes "$(yes_no grep -qF "$text" <<<"$out")"
  [ "$text" = "main exit 0" ] || verdict "$label: machine killed" yes "$(yes_no grep -qx 'main exit 137' <<<"$out")"
}
watch "job past its cap" "JOB_TIMEOUT_MINUTES" 3 60 "online false" "online true"
watch "job over, machine still on" "no longer needed" 60 60 "online true" "offline false"
watch "registration gone" "no longer needed" 60 60 "online false" "gone"
watch "never online" "unregister 7 (offline)" 60 3 "offline false"
watch "idle and online: left alone" "main exit 0" 60 3 "offline false" "online false"
watch "GitHub silent: left alone" "main exit 0" 60 3 "online false" "mute"
watch "a single missing answer during a job: left alone" "main exit 0" 60 60 "online true" "gone" "online true"
echo "== $failures mismatch(es)"
[ "$failures" -eq 0 ]
