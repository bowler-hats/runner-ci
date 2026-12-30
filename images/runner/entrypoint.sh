#!/usr/bin/env bash
# Ephemeral runner: one job, then the container stops and Docker restarts it fresh (/home/runner and /tmp as tmpfs).
# Scope: one private repository (REPO_x, owner/repo) or one organization (ORG_x, its runner group closed to public
# repositories). The personal token (PAT, PAT variable of this root process) is used to obtain a just-in-time runner
# configuration, valid for this runner and one job only; the runner and the jobs run as the runner user, with a fresh
# environment without the PAT: neither /proc/1/environ (root, 0400) nor the header that carries the PAT (root folder
# 0700, erased) is readable by them.
# Shared by two images: the runner's, where the job runs in this container, and the builder's (RUNNER_LAUNCH=vm, set in its
# Dockerfile), where the runner and its job run in a virtual machine that this container starts (images/builder/vm.sh).
set -euo pipefail
# Variables: REPO_1 or ORG_1, PAT_1... of the stack's variables, passed by the compose under the names GH_REPO, GH_ORG and PAT.
GH_REPO=${GH_REPO:-} GH_ORG=${GH_ORG:-}
if [ -n "$GH_REPO" ] && [ -n "$GH_ORG" ] || [ -z "$GH_REPO$GH_ORG" ]; then
  echo "scope: set exactly one of REPO_1 (owner/repo) or ORG_1 (organization) (REPO_2 or ORG_2 for the second service; BUILDER_REPO or BUILDER_ORG for the builder stack) in the stack's variables: stopping" >&2; exit 1
fi
: "${PAT:?personal token (PAT) empty: set PAT_1 (or PAT_2 for the second service, BUILDER_PAT for the builder stack) in the variables of the stack}"
if [ -n "$GH_REPO" ]; then
  [[ "$GH_REPO" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || { echo "served repository \"$GH_REPO\": owner/repo form expected: stopping" >&2; exit 1; }
  base="/repos/$GH_REPO" scope="repository $GH_REPO" short="${GH_REPO#*/}"
else
  [[ "$GH_ORG" =~ ^[A-Za-z0-9-]+$ ]] || { echo "organization \"$GH_ORG\": name expected (no slash): stopping" >&2; exit 1; }
  base="/orgs/$GH_ORG" scope="organization $GH_ORG" short="$GH_ORG"
fi
# Longest job, in minutes, before the runner is stopped (GitHub allows 5 days on a self-hosted runner, 6 h on its own).
timeout_minutes=${JOB_TIMEOUT_MINUTES:-360}
[[ "$timeout_minutes" =~ ^[1-9][0-9]*$ ]] || { echo "JOB_TIMEOUT_MINUTES \"$timeout_minutes\": whole number of minutes expected: stopping" >&2; exit 1; }
labels='["self-hosted", "Linux", "X64", "docker"]'
# DNS servers of the virtual machine: comma-separated https:// addresses, each on a public IPv4 address (a name could not be
# looked up yet; the local network is out of the machine's reach, by design). check_name_servers LIST: says what is wrong.
check_name_servers() {
  local server o1 o2 o3 o4 list byte='(0|[1-9][0-9]{0,2})'   # no leading zero: curl would read it as octal, another address
  [[ "$1" != *$'\n'* ]] || { echo "BUILDER_NAME_SERVERS: one line expected, servers separated by commas" >&2; return 1; }
  IFS=, read -ra list <<<"$1"
  # Four at most: each silent one costs the machine's start several seconds.
  (( ${#list[@]} >= 1 && ${#list[@]} <= 4 )) || { echo "BUILDER_NAME_SERVERS: 1 to 4 DNS servers expected, ${#list[@]} given" >&2; return 1; }
  for server in "${list[@]}"; do
    [[ "$server" =~ ^https://$byte\.$byte\.$byte\.$byte/[A-Za-z0-9._/-]*$ ]] \
      || { echo "BUILDER_NAME_SERVERS \"$server\": https://<IPv4 address>/<path> expected, as https://1.1.1.1/dns-query, comma-separated without spaces" >&2; return 1; }
    o1=${BASH_REMATCH[1]} o2=${BASH_REMATCH[2]} o3=${BASH_REMATCH[3]} o4=${BASH_REMATCH[4]}
    (( o1 <= 255 && o2 <= 255 && o3 <= 255 && o4 <= 255 )) || { echo "BUILDER_NAME_SERVERS \"$server\": not an IPv4 address" >&2; return 1; }
    # The private addresses the proxy refuses (images/egress/squid.conf).
    if (( o1 == 0 || o1 == 10 || o1 == 127 || o1 >= 224 || (o1 == 100 && o2 >= 64 && o2 <= 127) || (o1 == 169 && o2 == 254) \
       || (o1 == 172 && o2 >= 16 && o2 <= 31) || (o1 == 192 && o2 == 168) || (o1 == 198 && (o2 == 18 || o2 == 19)) \
       || (o1 == 192 && o2 == 0 && (o3 == 0 || o3 == 2)) || (o1 == 198 && o2 == 51 && o3 == 100) || (o1 == 203 && o2 == 0 && o3 == 113) )); then
      echo "BUILDER_NAME_SERVERS \"$server\": private address refused: the virtual machine never reaches the local network, a DNS server there included; give a public one" >&2; return 1
    fi
  done
}
if [ "${RUNNER_LAUNCH:-}" = vm ]; then
  # Its own label, alone: a job lands here only by asking for it (never through "self-hosted" or "docker").
  labels='["docker-vm"]'
  [ -c /dev/kvm ] || { echo "/dev/kvm missing: hardware virtualization is off on this host (firmware setting), or the device is not given to the container: stopping" >&2; exit 1; }
  check_name_servers "${NAME_SERVERS:-}" || { echo "stopping" >&2; exit 1; }
fi
pid="" runner_id=""
api() {   # api METHOD path jq-filter [JSON body file] ; return code: that of curl or jq (token refused: stop before any registration)
  local d r=0; d=$(mktemp -d)   # root, 0700: the PAT does not appear in curl's command line
  printf 'Authorization: Bearer %s\n' "$PAT" > "$d/h"
  curl -fsS -m 20 -X "$1" -H @"$d/h" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
    ${4:+--data-binary @"$4"} "https://api.github.com$2" | jq -er "$3" || r=$?
  rm -rf "$d"
  return "$r"
}
# HTTP status only (no body): api_status path
api_status() {
  local d; d=$(mktemp -d)
  printf 'Authorization: Bearer %s\n' "$PAT" > "$d/h"
  curl -sS -m 20 -o /dev/null -w '%{http_code}' -H @"$d/h" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
    "https://api.github.com$1" 2>/dev/null || true
  rm -rf "$d"
}
# Environment of the runner and the jobs: only what follows (egress through the stack's proxy included, two of the three ENV
# of the official image, images/Dockerfile of the runner, and CHROME, the browser of this image), never the PAT. The third,
# ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT, would copy the diagnostic log, which quotes the job, to the host's disk. The
# job-started hook (job-started.sh, in the image) runs before every job and refuses a public repository, a pull request
# from a fork and, when ALLOWED_ACTORS is set, any other actor: the workflow cannot change it, since it lives in the image
# and in the runner's own environment.
# In a subshell where REPLACE_SHELL is set, the command takes the place of the subshell: its process id is the command's own.
as_runner() { ${REPLACE_SHELL:+exec} setpriv --reuid=runner --regid=runner --init-groups --reset-env -- \
  env HOME=/home/runner PATH="$PATH" RUSTUP_HOME="${RUSTUP_HOME:-}" CARGO_HOME=/home/runner/cargo \
  http_proxy="${http_proxy:-}" https_proxy="${https_proxy:-}" HTTP_PROXY="${HTTP_PROXY:-}" HTTPS_PROXY="${HTTPS_PROXY:-}" \
  no_proxy="${no_proxy:-}" NO_PROXY="${NO_PROXY:-}" NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-}" \
  RUNNER_MANUALLY_TRAP_SIG="${RUNNER_MANUALLY_TRAP_SIG:-}" \
  ImageOS="${ImageOS:-}" CHROME="${CHROME:-}" ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/job-started.sh ALLOWED_ACTORS="${ALLOWED_ACTORS:-}" \
  RUNNER_CI_HOOK=1 "$@"; }

# Virtual machine of the builder image: QEMU as the runner user, with the group of /dev/kvm and nothing else; the runner's
# configuration goes through its standard input. In a subshell replaced by the command: the background process is vm.sh itself.
as_vm() { exec setpriv --reuid=runner --regid=runner --groups "$(stat -c %g /dev/kvm)" --reset-env -- \
  env PATH="$PATH" http_proxy="${http_proxy:-}" ALLOWED_ACTORS="${ALLOWED_ACTORS:-}" VM_CPUS="${VM_CPUS:-4}" NAME_SERVERS="${NAME_SERVERS:-}" "$@"; }

# Unregister a runner: unregister ID REASON ; prints GitHub's answer (204 deleted, 404 already gone, 422 a job runs in it),
# left in unregister_code.
unregister() {
  local d; d=$(mktemp -d)
  printf 'Authorization: Bearer %s\n' "$PAT" > "$d/h"
  unregister_code=$(curl -sS -m 5 -o /dev/null -w '%{http_code}' -X DELETE -H @"$d/h" -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" "https://api.github.com$base/actions/runners/$1" 2>/dev/null || true)
  rm -rf "$d"
  echo "runner $1, unregistration asked ($2): HTTP ${unregister_code:-no answer}"
}
# Does this runner have a job? Its worker process says so; before it exists, or for a virtual machine, whose processes are not
# visible from here, GitHub does: it shows the runner busy, or refuses to remove it (422, on which GitHub's own controller of
# runners relies too: actions-runner-controller, runner_graceful_stop.go). Removed: no job can reach it any more.
# GitHub silent (or refusing the token): no job for a runner without a worker; perhaps one for a virtual machine, which cannot be seen (unsure: asked again).
unsure=""
has_job() {
  unsure=""
  if [ "${RUNNER_LAUNCH:-}" != vm ] && grep -qsa 'Runner\.Worker' /proc/[0-9]*/cmdline; then return 0; fi
  [ "$(api GET "$base/actions/runners/$runner_id" '.busy | tostring' 2>/dev/null || true)" != true ] || return 0
  unregister "$runner_id" "container stopped"
  case "$unregister_code" in
    204 | 404) runner_id=""; return 1 ;;
    422) return 0 ;;
    *) unsure=yes; [ "${RUNNER_LAUNCH:-}" = vm ] ;;
  esac
}
# Wait for the end of the job, DRAIN_SECONDS from the stop at most (first argument: that moment, in SECONDS), and not once the
# proxy is gone (three checks in a row, about 30 s): a job without the network does not end well. curl runs as root: a job cannot freeze it.
drain() {
  local missed=0 ask=$(( SECONDS + 30 ))
  echo "Stop asked while a job ${unsure:+perhaps }runs: waiting for its end, $DRAIN_SECONDS s at most"
  while kill -0 "$pid" 2>/dev/null; do
    if (( SECONDS >= $1 )); then echo "Job still running $DRAIN_SECONDS s after the stop was asked: canceling it" >&2; return 0; fi
    if curl --noproxy '*' -s -m 5 -o /dev/null "${http_proxy:-}" 2>/dev/null; then missed=0; else missed=$(( missed + 1 )); fi
    if (( missed >= 3 )); then echo "Egress proxy gone while the job was ending: canceling it" >&2; return 0; fi
    if [ -n "$unsure" ] && (( SECONDS >= ask && SECONDS + 30 < $1 )); then has_job || return 0; ask=$(( SECONDS + 30 )); fi
    sleep 5
  done
  echo "Job over: stopping"
}
# Stop requested (docker stop, or a new version of this stack): an idle runner is unregistered and stopped at once; a job in
# progress first has DRAIN_SECONDS to end, and the runner takes no other. Then the runner is told (CAP_KILL: it runs under
# another uid), which cancels its job and reports it to GitHub at once (a virtual machine is just ended: GitHub sees its job
# lost some 10 minutes later); whatever still runs after STOP_SECONDS is killed. Both,
# and the unregistration, fit in the compose's stop_grace_period (9 minutes), itself under the 15 minutes after which Dockhand
# gives up a deployment, image download included. A runner left registered anyway (container killed, host restarted) is
# deleted by a running container of the stack (leftovers, below): so is one stopped by hand with its whole stack, since the
# proxy, through which GitHub is reached, stops first.
DRAIN_SECONDS=${DRAIN_SECONDS:-480}
STOP_SECONDS=20
on_stop() {
  trap '' TERM INT   # a second request would end the runner before it has reported its job
  local deadline=$(( SECONDS + DRAIN_SECONDS )) limit
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    if has_job; then drain "$deadline"; fi
    kill -TERM "$pid" 2>/dev/null || true
    ( sleep "$STOP_SECONDS"; echo "Runner still running $STOP_SECONDS s after it was told to stop: killing it" >&2; kill_runner_user ) & limit=$!
    wait "$pid" || true
    kill -KILL "$limit" 2>/dev/null || true
    wait "$limit" 2>/dev/null || true   # otherwise the shell prints the whole command it killed
  fi
  [ -z "$runner_id" ] || unregister "$runner_id" "container stopped"
  exit 0
}
trap on_stop TERM INT

# Job duration cap: once a job runs (a Runner.Worker process exists), the runner and every process of the runner user are
# killed after LIMIT seconds; GitHub then fails the job (runner lost) and Docker restarts the container fresh.
# Before that, every CHECK seconds: the registration is read, gone (404) while no job runs means GitHub dropped this
# runner (a listener that took a job and hangs without starting it, actions/runner#4855), and offline at two reads in a row
# means a listener that lost GitHub and does not come back; and the end-of-life date of the runner version is read again,
# passed means GitHub no longer sends it jobs while it still shows online (the served repositories would keep choosing it):
# in each case it is stopped the same way, and removed in the last two (before the stop, which ends this container).
# watch_job PID LIMIT_SECONDS POLL_SECONDS CHECK_SECONDS
kill_runner_user() { local p; for p in /proc/[0-9]*; do [ "$(stat -c %u "$p" 2>/dev/null)" = 1001 ] && kill -KILL "${p#/proc/}" 2>/dev/null || true; done; }
watch_job() {
  local start="" checked=$SECONDS state offline=0
  while kill -0 "$1" 2>/dev/null; do
    if [ -z "$start" ] && grep -qsa 'Runner\.Worker' /proc/[0-9]*/cmdline; then start=$SECONDS; fi
    if [ -n "$start" ] && (( SECONDS - start >= $2 )); then
      echo "Job running for more than $(( $2 / 60 )) min (JOB_TIMEOUT_MINUTES): stopping the runner and the job" >&2
      kill_runner_user; return 0
    fi
    if [ -z "$start" ] && (( SECONDS - checked >= $4 )); then
      checked=$SECONDS
      state=$(api GET "$base/actions/runners/$runner_id" .status 2>/dev/null) || state=""
      [ -n "$state" ] || [ "$(api_status "$base/actions/runners/$runner_id")" != 404 ] || state=gone
      if [ "$state" = gone ]; then
        echo "Runner no longer registered on GitHub and no job started: stopping it (restarted fresh)" >&2
        kill_runner_user; return 0
      fi
      # GitHub does not answer (empty state): nothing is concluded.
      if [ "$state" = offline ]; then offline=$(( offline + 1 )); else offline=0; fi
      if (( offline >= 2 )) && ! grep -qsa 'Runner\.Worker' /proc/[0-9]*/cmdline; then
        echo "Runner offline on GitHub at two checks in a row ($4 s apart) and no job started: stopping it (restarted fresh)" >&2
        unregister "$runner_id" "offline"; kill_runner_user; return 0
      fi
      if [[ "$(eol_state)" == passed\ * ]] && ! grep -qsa 'Runner\.Worker' /proc/[0-9]*/cmdline; then
        echo "runner $version past its end-of-life date (GitHub) while waiting for a job: stopping and removing it" >&2
        unregister "$runner_id" "past end-of-life"; kill_runner_user; return 0
      fi
    fi
    sleep "$3"
  done
}

# The same for a virtual machine, whose processes are not visible from here: GitHub's answer about this runner is read every
# POLL seconds. Busy: the job runs (its cap counts from there). Offline for START_SECONDS without a job (a machine that did not
# start, or lost its network), or past the end of life while idle: stopped and removed. Job over or registration gone at two
# reads in a row while the machine still runs: stopped (it powers itself off otherwise).
# watch_vm PID LIMIT_SECONDS POLL_SECONDS START_SECONDS CHECK_SECONDS
watch_vm() {
  local start="" over=0 seen_online=$SECONDS checked=$SECONDS state
  while sleep "$3"; kill -0 "$1" 2>/dev/null; do
    state=$(api GET "$base/actions/runners/$runner_id" '"\(.status) \(.busy)"' 2>/dev/null) || state=""
    [ -n "$state" ] || [ "$(api_status "$base/actions/runners/$runner_id")" != 404 ] || state=gone
    case "$state" in
      *\ true) start=${start:-$SECONDS} over=0 ;;
      gone) over=$(( over + 1 )) ;;
      online\ *) seen_online=$SECONDS over=$(( ${start:+over + 1} + 0 )) ;;
      offline\ *) over=$(( ${start:+over + 1} + 0 )) ;;
      *) seen_online=$SECONDS ;;   # GitHub does not answer: nothing is concluded
    esac
    if [ -n "$start" ] && (( SECONDS - start >= $2 )); then
      echo "Job running for more than $(( $2 / 60 )) min (JOB_TIMEOUT_MINUTES): stopping the virtual machine and the job" >&2
      kill_runner_user; return 0
    fi
    if (( over >= 2 )); then
      echo "Runner no longer needed by GitHub (job over, or registration gone) and virtual machine still running: stopping it" >&2
      kill_runner_user; return 0
    fi
    if [ -z "$start" ] && (( SECONDS - seen_online >= $4 )); then
      echo "Runner offline for more than $4 s without a job: stopping the virtual machine (restarted fresh)" >&2
      unregister "$runner_id" "offline"; kill_runner_user; return 0
    fi
    if [ -z "$start" ] && (( SECONDS - checked >= $5 )); then
      checked=$SECONDS
      if [[ "$(eol_state)" == passed\ * ]]; then
        echo "runner $version past its end-of-life date (GitHub) while waiting for a job: stopping and removing it" >&2
        unregister "$runner_id" "past end-of-life"; kill_runner_user; return 0
      fi
    fi
  done
}

# The runner's diagnostic log stays in its folder, in memory: it quotes the job's workflow and commands, which must not reach
# the host's disk through Docker's log (the runner's own output, which goes there, names the job and its result). Its last
# lines are printed only when the runner ended without any job (no log of a worker), to say why. Read as the runner user: a
# job could leave a link there to a file of root's. And for a few seconds at most: what a job left running, under the same user, can
# freeze this reading, never the end of the container.
print_diagnostics() {
  as_runner sh -c 'cd /home/runner/_diag 2>/dev/null || exit 0
    for f in Worker_*; do [ ! -e "$f" ] || exit 0; done
    for f in Runner_*.log; do last=$f; done
    [ -f "$last" ] || exit 0
    echo "Runner ended without a job; last lines of its diagnostic log:"; tail -n 40 "$last" | head -c 16384' || true
}

# Network check at every start, as the jobs' user: with no direct route to the outside and with the proxy refusing the
# local network, the runner registers; otherwise it stops without registering (badly deployed stack, Docker < 28...).
mismatch() { echo "MISMATCH network: $*: stopping" >&2; exit 1; }
# No IPv6 (IPv4 networks of the compose): otherwise the proxy's address lists and the IPv4 isolation would not cover everything.
if awk '$6 != "lo" { t = 1 } END { exit !t }' /proc/net/if_inet6 2>/dev/null; then
  mismatch "IPv6 address other than lo in the container: the proxy lists and the isolation only cover IPv4"
fi
if awk 'NR > 1 && $2 == "00000000" { t = 1 } END { exit !t }' /proc/net/route \
  || as_runner curl --noproxy '*' -sS -m 5 -o /dev/null https://1.1.1.1/ 2>/dev/null; then
  mismatch "route to the outside without the proxy (runners network not internal)"
fi
# Host on the bridge: without the isolated mode (Docker < 28), the host keeps the network's first address and answers ARP.
# In isolated mode, that address goes to a container (usually the proxy), which Docker's DNS names: not the host.
network=$(awk 'NR > 1 && $2 != "00000000" && $3 == "00000000" { print $2; exit }' /proc/net/route)
[ ${#network} = 8 ] || mismatch "runners network not found in /proc/net/route"
host="$((16#${network:6:2})).$((16#${network:4:2})).$((16#${network:2:2})).$((16#${network:0:2} + 1))"
as_runner curl --noproxy '*' -s -m 2 -o /dev/null "http://$host:9/" 2>/dev/null || true
if awk -v ip="$host" '$1 == ip && $3 != "0x0" { t = 1 } END { exit !t }' /proc/net/arp && ! getent hosts "$host" >/dev/null; then
  mismatch "the host answers on the runners network ($host; Docker >= 28 required for the isolated mode)"
fi
# Proxy reachable: it answers by itself (400, invalid URL) to a direct request, forwarding nothing.
alive=""
for _ in {1..15}; do   # the proxy may start after the runner (compose starts it last), once it knows the address to refuse
  [ -n "${http_proxy:-}" ] && as_runner curl --noproxy '*' -s -m 5 -o /dev/null "$http_proxy" 2>/dev/null && { alive=1; break; }
  sleep 2
done
[ -n "$alive" ] || mismatch "the egress proxy does not answer (egress service stopped or still looking for the public address, see its log; or proxy missing from the environment)"
# 192.0.2.1 (reserved for examples): no device answers there; a proxy that forwards the request therefore gets no answer.
# Refusal by the proxy itself (squid header), and not a 403 that the targeted device would have returned through a permissive proxy.
refused() {
  response=$(as_runner curl -sS -m 10 -o /dev/null -D - "http://$1/" 2>/dev/null || true)
  printf '%s\n' "$response" | head -n 1 | grep -q '^HTTP/[0-9.]* 403' \
    && printf '%s\n' "$response" | grep -qi '^X-Squid-Error: ERR_ACCESS_DENIED'
}
refused 192.0.2.1 \
  || mismatch "the proxy did not refuse the local network ($(printf '%s' "$response" | head -n 1 | tr -d '\r' | grep . || echo 'request forwarded, no answer'))"
# And public Internet accepted (otherwise registration would fail later with a misleading message about the token).
as_runner curl -sS -m 10 -o /dev/null https://api.github.com/zen 2>/dev/null \
  || mismatch "the proxy refuses public Internet too (api.github.com): proxy rules to review"
# Public addresses that lead back to the local network (images/egress/squid.conf): the one some routers answer, and the
# connection's own, which this runner asks for itself, through the proxy, rather than trust what the proxy learned.
home=$({ as_runner curl -sS --fail -m 10 https://www.cloudflare.com/cdn-cgi/trace | sed -n 's/^ip=//p'
         as_runner curl -sS --fail -m 10 https://checkip.amazonaws.com/; } 2>/dev/null | tr -d '\r' | grep -xE '[0-9]{1,3}(\.[0-9]{1,3}){3}' | sort -u || true)
[ -n "$home" ] || mismatch "public address of this connection unknown (www.cloudflare.com and checkip.amazonaws.com give none): its refusal by the proxy cannot be checked"
for address in 212.27.38.253 $home; do   # the address itself is never printed: a log is easily pasted
  refused "$address" || mismatch "the proxy does not refuse a public address that leads back to the local network (older proxy image, or an address that changed less than two minutes ago)"
done
echo "Network: direct egress closed, local network refused and public Internet accepted by the proxy (startup check)"

# Never on a public repository: the code of a pull request from a fork would run on the host (GitHub docs, security of
# self-hosted runners). Repository: it must say it is private (the API's private field). Organization: the runner group
# must refuse public repositories (allows_public_repositories false, the default), so GitHub never sends their jobs here.
if [ -n "$GH_REPO" ]; then
  private=$(api GET "$base" ".private | tostring") || { echo "$scope unreadable: GitHub refuses the PAT (expired, wrong repository) or does not answer (curl line above): stopping" >&2; exit 1; }
  [ "$private" = true ] || { echo "$scope public (or visibility unknown: $private): a self-hosted runner never serves a public repository: stopping" >&2; exit 1; }
  group_id=1   # a repository's runners are in its default group
else
  group=${RUNNER_GROUP:-Default}
  [[ "$group" =~ ^[A-Za-z0-9\ ._-]+$ ]] || { echo "RUNNER_GROUP \"$group\": letters, digits, spaces, dots, dashes or underscores expected: stopping" >&2; exit 1; }
  found=$(api GET "$base/actions/runner-groups?per_page=100" ".runner_groups[] | select(.name == \"$group\") | \"\\(.id) \\(.allows_public_repositories)\"") \
    || { echo "runner group \"$group\" of $scope unreadable: GitHub refuses the PAT (expired, wrong organization, Self-hosted runners permission missing), the group does not exist, or GitHub does not answer: stopping" >&2; exit 1; }
  read -r group_id public <<<"$found"
  [ "$public" = false ] || { echo "runner group \"$group\" of $scope allows public repositories ($public): a self-hosted runner never serves a public repository: stopping" >&2; exit 1; }
fi

if [ "${RUNNER_LAUNCH:-}" = vm ]; then
  # The host's kernel holds the wall between a job and the host (KVM): its fixes only apply once the host has restarted.
  days=$(( $(cut -d. -f1 /proc/uptime) / 86400 ))
  (( days <= 35 )) || echo "WARNING host not restarted for $days days: the fixes of its kernel, which isolates the virtual machines, wait for a restart" >&2
  version=$(cat /opt/vm/runner-version)
else
# Fresh runner folder: /home/runner is a tmpfs owned by the runner user (without CAP_CHOWN or CAP_DAC_OVERRIDE, root
# cannot write there: the copy is done as runner).
as_runner sh -c 'cp -a /opt/runner-image/. /home/runner/ && mkdir -p /home/runner/cargo /home/runner/_work'

# Runner version: a just-in-time runner never updates itself (its configuration disables it), so the image must follow
# GitHub's releases (Renovate, then a release of this stack). Past the date GitHub gives for this version, no job reaches
# it: the runner is then not registered at all (and an idle one is stopped, see watch_job), so the served repositories
# fall back to GitHub's runners; before that date, it is printed at every start. The check waits one hour before
# stopping (Docker restarts the container).
version=$(as_runner /home/runner/bin/Runner.Listener --version 2>/dev/null | tr -d '\r' | grep -xE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
fi
# eol_state: prints "passed DATE", "until DATE", "none" or "unknown REASON" for this version
eol_state() {
  local eol eol_s
  [ -n "$version" ] || { echo "unknown version unreadable (bin/Runner.Listener --version)"; return; }
  eol=$(api GET "$base/actions/runners/deprecations/$version" '.runtime_deprecates_at // "none"' 2>/dev/null) \
    || { echo "unknown deprecations endpoint unreadable"; return; }
  [ "$eol" = none ] && { echo none; return; }
  eol_s=$(date -d "$eol" +%s 2>/dev/null) || { echo "unknown date unreadable ($eol)"; return; }
  if (( eol_s <= $(date +%s) )); then echo "passed $eol"; else echo "until $eol"; fi
}
state=$(eol_state)
case "$state" in
  passed\ *) echo "runner $version no longer receives jobs since ${state#passed } (GitHub): a new release of this stack is needed; not registering, retry in 1 h" >&2
            sleep 3600 & wait $! || true; exit 1 ;;
  until\ *) echo "WARNING runner $version receives jobs until ${state#until } (GitHub): merge the runner bump and release this stack before then" >&2 ;;
  unknown\ *) echo "end-of-life date of runner ${version:-?} not checked: ${state#unknown }" >&2 ;;
esac

# Leftovers: a runner of this stack whose container ended without unregistering it stays listed offline on GitHub. Its
# just-in-time configuration served a single connection, so it never comes back. offline_leftovers prints "id name" of
# the offline, idle runners whose name carries this stack's prefix. Every running container lists them every 2 minutes
# (sweep_seconds) and deletes those already listed at its previous pass (sweep_pass), never its own runner: a sibling
# registering at that moment is offline for a few seconds only, never at two passes in a row, while a runner stopped
# during a redeployment, still shown online for a while, is caught at a later pass instead of escaping a single check.
prefix="${RUNNER_PREFIX:-docker}-${short}-"
offline_leftovers() {
  api GET "$base/actions/runners?per_page=100" '.runners[] | "\(.id) \(.status) \(.busy) \(.name)"' 2>/dev/null \
    | while read -r id status busy rname; do
        [[ "$id" =~ ^[0-9]+$ && "$status" = offline && "$busy" = false && "$rname" == "$prefix"* ]] && echo "$id $rname"
      done || true
}
sweep_pass() {
  local now id rname
  now=$(offline_leftovers)
  while read -r id rname; do
    if [[ -n "$id" && $'\n'"$seen"$'\n' == *$'\n'"$id "* && "$id" != "${runner_id:-}" ]]; then
      unregister "$id" "left offline: $rname"
    fi
  done <<< "$now"
  seen=$now
}
sweep_seconds=120
seen=$(offline_leftovers)

# Expiration date of the PAT: GitHub returns it with every answer, and only the holder of the token can read it. It is printed
# and added to the runner's labels (pat-expires-YYYY-MM-DD, UTC; pat-expires-never when GitHub answers without a date), so that a monitor that lists the runners
# can warn before that date without holding the token. No job asks for this label: the routing does not change. Unreadable: no
# label, and the registration goes on.
pat_expiry() {   # prints YYYY-MM-DD, "never", or nothing
  local d head value; d=$(mktemp -d)
  printf 'Authorization: Bearer %s\n' "$PAT" > "$d/h"
  head=$(curl -fsS -m 20 -o /dev/null -D - -H @"$d/h" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
    "https://api.github.com/rate_limit" 2>/dev/null) || { rm -rf "$d"; return 0; }
  rm -rf "$d"
  value=$(sed -n 's/^github-authentication-token-expiration:[[:space:]]*//Ip' <<<"$head" | tr -d '\r' | tail -n 1)
  if [ -n "$value" ]; then date -u -d "$value" +%F 2>/dev/null || true; else echo never; fi
}
expiry=$(pat_expiry) || expiry=""
case "$expiry" in
  "") echo "expiration date of the PAT not read" >&2 ;;
  never) echo "PAT without an expiration date: prefer one with a date" >&2 ;;
  *) if [[ "$expiry" < "$(date -u -d '+30 days' +%F)" ]]; then echo "WARNING the PAT expires on $expiry: renew it before that date (GUIDE, step 1)" >&2
     else echo "PAT expires on $expiry"; fi ;;
esac

# Just-in-time configuration: valid for this runner and one job; an unused one is removed by GitHub. Unique name (the
# container keeps its hostname from one job to the next).
name="${prefix}$(hostname)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
body=$(mktemp)
jq -n --arg name "$name" --argjson group "$group_id" --arg expiry "$expiry" --argjson labels "$labels" \
  '{name: $name, runner_group_id: $group, labels: ($labels + (if $expiry == "" then [] else ["pat-expires-" + $expiry] end)), work_folder: "_work"}' > "$body"
read -r runner_id jit < <(api POST "$base/actions/runners/generate-jitconfig" '"\(.runner.id) \(.encoded_jit_config)"' "$body") \
  || { rm -f "$body"; echo "no runner configuration: GitHub refuses the PAT (expired, wrong $scope, permission missing: Administration for a repository, Self-hosted runners for an organization; repository runners not allowed by its organization) or does not answer (curl line above): stopping" >&2; exit 1; }
rm -f "$body"
[[ "$runner_id" =~ ^[0-9]+$ && -n "${jit:-}" ]] || { echo "unexpected answer to the runner configuration request: stopping" >&2; exit 1; }

# The configuration holds this runner's credentials, as the .credentials file of a classically registered runner does:
# readable by the runner user, hence by its job, and worthless once the job is done.
echo "Runner $name ($scope, group id $group_id, label ${labels//[^a-zA-Z0-9,-]/}): just-in-time configuration received"
if [ "${RUNNER_LAUNCH:-}" = vm ]; then
  ( as_vm /usr/local/bin/vm.sh <<<"$jit" ) & pid=$!
else
  cd /home/runner
  ( REPLACE_SHELL=1; as_runner ./run.sh --jitconfig "$jit" ) & pid=$!   # pid is run.sh itself: it gets the TERM of on_stop
fi
unset jit
( while sleep "$sweep_seconds"; do sweep_pass || true; done ) & sweep=$!
if [ "${RUNNER_LAUNCH:-}" = vm ]; then watch_vm "$pid" $(( timeout_minutes * 60 )) 30 300 300 & else watch_job "$pid" $(( timeout_minutes * 60 )) 15 300 & fi
set +e; wait "$pid"; rc=$?; set -e
kill "$!" "$sweep" 2>/dev/null || true
if [ "${RUNNER_LAUNCH:-}" != vm ]; then
  end=$(( SECONDS + 5 ))   # held by this shell alone, without another process that the job's leftovers could prevent
  while (( SECONDS < end )) && IFS= read -r -t 5 line; do printf '%s\n' "$line"; done < <(print_diagnostics 2>&1)
fi
exit "$rc"
