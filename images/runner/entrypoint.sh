#!/usr/bin/env bash
# Ephemeral runner: one job, then the container stops and Docker restarts it fresh (/home/runner and /tmp as tmpfs).
# The personal token (PAT, PAT variable of this root process) is used to obtain a one-hour registration token; the runner
# and the jobs run as the runner user, with a fresh environment without the PAT: neither /proc/1/environ (root, 0400)
# nor the header that carries the PAT (root folder 0700, erased) is readable by them.
set -euo pipefail
# Variables: REPO_1, PAT_1... of the .env, passed by the compose under these two names.
: "${GH_REPO:?served repository empty: set REPO_1 (or REPO_2 for the second service) in .env, as owner/repo}"
: "${PAT:?personal token (PAT) empty: set PAT_1 (or PAT_2 for the second service) in .env}"
[[ "$GH_REPO" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || { echo "served repository \"$GH_REPO\": owner/repo form expected: stopping" >&2; exit 1; }
pid=""
api() {   # api METHOD path jq-filter ; return code: that of curl or jq (token refused: stop before any registration)
  local d r=0; d=$(mktemp -d)   # root, 0700: the PAT does not appear in curl's command line
  printf 'Authorization: Bearer %s\n' "$PAT" > "$d/h"
  curl -fsS -X "$1" -H @"$d/h" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
    "https://api.github.com/repos/${GH_REPO}$2" | jq -er "$3" || r=$?
  rm -rf "$d"
  return "$r"
}
# Environment of the runner and the jobs: only what follows (egress through the stack's proxy included, and the three ENV
# of the official image, images/Dockerfile of the runner), never the PAT.
as_runner() { setpriv --reuid=runner --regid=runner --init-groups --reset-env -- \
  env HOME=/home/runner PATH="$PATH" RUSTUP_HOME="$RUSTUP_HOME" CARGO_HOME=/home/runner/cargo \
  http_proxy="${http_proxy:-}" https_proxy="${https_proxy:-}" HTTP_PROXY="${HTTP_PROXY:-}" HTTPS_PROXY="${HTTPS_PROXY:-}" \
  no_proxy="${no_proxy:-}" NO_PROXY="${NO_PROXY:-}" NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-}" \
  RUNNER_MANUALLY_TRAP_SIG="${RUNNER_MANUALLY_TRAP_SIG:-}" ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT="${ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT:-}" \
  ImageOS="${ImageOS:-}" "$@"; }

# Stop requested (docker stop): stop the runner (CAP_KILL: it runs under another uid), then unregister it.
on_stop() {
  [ -n "$pid" ] && { kill -TERM "$pid" 2>/dev/null || true; wait "$pid" || true; }
  if [ -f /home/runner/.runner ]; then
    tok=$(api POST /actions/runners/remove-token .token 2>/dev/null) && (cd /home/runner && as_runner ./config.sh remove --token "$tok" >/dev/null 2>&1) || true
  fi
  exit 0
}
trap on_stop TERM INT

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
for _ in 1 2 3; do   # the proxy may start after the runner (depends_on only waits for its launch)
  [ -n "${http_proxy:-}" ] && as_runner curl --noproxy '*' -s -m 5 -o /dev/null "$http_proxy" 2>/dev/null && { alive=1; break; }
  sleep 2
done
[ -n "$alive" ] || mismatch "the egress proxy does not answer (egress service stopped, or proxy missing from the environment)"
# 192.0.2.1 (reserved for examples): no device answers there; a proxy that forwards the request therefore gets no answer.
response=$(as_runner curl -sS -m 10 -o /dev/null -D - http://192.0.2.1/ 2>/dev/null || true)
# Refusal by the proxy itself (squid header), and not a 403 that the targeted device would have returned through a permissive proxy.
printf '%s\n' "$response" | head -n 1 | grep -q '^HTTP/[0-9.]* 403' \
  && printf '%s\n' "$response" | grep -qi '^X-Squid-Error: ERR_ACCESS_DENIED' \
  || mismatch "the proxy did not refuse the local network ($(printf '%s' "$response" | head -n 1 | tr -d '\r' | grep . || echo 'request forwarded, no answer'))"
# And public Internet accepted (otherwise registration would fail later with a misleading message about the token).
as_runner curl -sS -m 10 -o /dev/null https://api.github.com/zen 2>/dev/null \
  || mismatch "the proxy refuses public Internet too (api.github.com): proxy rules to review"
echo "Network: direct egress closed, local network refused and public Internet accepted by the proxy (startup check)"

# Never on a public repository: the code of a pull request from a fork would run on the host (GitHub docs, security of
# self-hosted runners). The repository must say it is private (the API's private field, readable with the runner token alone).
private=$(api GET "" ".private | tostring") || { echo "repository $GH_REPO unreadable: GitHub refuses the PAT (expired, wrong repository) or does not answer (curl line above): stopping" >&2; exit 1; }
[ "$private" = true ] || { echo "repository $GH_REPO public (or visibility unknown: $private): a self-hosted runner never serves a public repository: stopping" >&2; exit 1; }

reg=$(api POST /actions/runners/registration-token .token) || { echo "no registration token: GitHub refuses the PAT (expired, wrong repository, Administration permission missing) or does not answer (curl line above): stopping" >&2; exit 1; }

# Fresh runner folder: /home/runner is a tmpfs owned by the runner user (without CAP_CHOWN or CAP_DAC_OVERRIDE, root
# cannot write there: the copy is done as runner).
as_runner sh -c 'cp -a /opt/runner-image/. /home/runner/ && mkdir -p /home/runner/cargo /home/runner/_work'

name="${RUNNER_PREFIX:-docker}-${GH_REPO#*/}-$(hostname)"
cd /home/runner
as_runner ./config.sh --unattended --ephemeral --replace \
  --url "https://github.com/${GH_REPO}" --token "$reg" --name "$name" --labels docker --work _work
unset reg

as_runner ./run.sh & pid=$!
wait "$pid"
