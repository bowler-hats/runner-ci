#!/usr/bin/env bash
# Replayable test of the runner-ci stack (network isolation of the jobs), on a machine with Docker >= 28 and compose.
# Starts the real egress proxy, replaces the runner with a curl "job" (same network, same egress environment) and
# adds "lan", an ordinary container that plays the local-network machine. Each line: expected, obtained, verdict.
# Usage: tests/network-test.sh   (exit code 1 if a test fails; IMAGE_EGRESS=<image> to test an already built proxy image,
# otherwise images/egress is built here)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
export REPO_1=test/test PAT_1=test
if [ -z "${IMAGE_EGRESS:-}" ]; then
  docker build -q -t runner-ci-egress:test images/egress >/dev/null || { echo "proxy image not built"; exit 2; }
  export IMAGE_EGRESS=runner-ci-egress:test
fi
C=(docker compose -p test-network --env-file .env.example -f docker-compose.yml -f tests/compose-network-test.yml)
"${C[@]}" up -d egress repo-1 lan neighbor >/dev/null 2>&1 || { echo "test stack not started"; exit 2; }
trap '"${C[@]}" down -v >/dev/null 2>&1; kill "$srv" 2>/dev/null' EXIT
python3 -m http.server 8099 --bind 0.0.0.0 >/dev/null 2>&1 & srv=$!
sleep 4
for _ in $(seq 30); do docker exec test-network-repo-1-1 curl -s -m 2 --noproxy "*" -o /dev/null http://egress:3128/ && break; sleep 1; done   # the proxy starts once it knows the address to refuse
ip_of() { docker inspect "$1" -f "{{(index .NetworkSettings.Networks \"$2\").IPAddress}}"; }
LAN=$(ip_of test-network-lan-1 test-network_egress)
NEIGHBOR=$(ip_of test-network-neighbor-1 test-network_runners-2)
GW=$(docker network inspect test-network_egress -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}')
SQ=$(ip_of test-network-egress-1 test-network_egress)
HOST=$(hostname -I | awk '{print $1}')
failures=0
verdict() { # label expected obtained
  local ok=no pattern; local IFS='|'
  for pattern in $2; do case "$3" in $pattern) ok=yes;; esac; done
  unset IFS
  [ "$ok" = yes ] || failures=$((failures + 1))
  printf '%-50s expected %-12s obtained %-8s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
# HTTP code / code of the CONNECT response (000: no response).
job() { docker exec test-network-repo-1-1 curl -sS -m 6 -o /dev/null -w '%{http_code}/%{http_connect}' "$@" 2>/dev/null; echo; }
lan() { docker exec test-network-lan-1 wget -qO /dev/null -T 4 "$1" >/dev/null 2>&1 && echo open || echo closed; }

echo "== Controls: from an ordinary container (lan), the host and the neighbor (job of another repository, $NEIGHBOR) answer"
verdict "lan -> host $GW:8099" open "$(lan "http://$GW:8099/")"
verdict "neighbor -> itself (nginx)" open "$(docker exec test-network-neighbor-1 wget -qO /dev/null -T 4 http://127.0.0.1/ >/dev/null 2>&1 && echo open || echo closed)"
echo "== Job that ignores the proxy (--noproxy '*')"
for target in "http://$LAN/" "http://$NEIGHBOR/" "http://$GW:8099/" "http://$HOST:8099/" "http://172.17.0.1:8099/" "http://$SQ:3128/" "https://1.1.1.1/" "http://192.168.1.1/"; do
  verdict "direct $target" "000/000" "$(job --noproxy '*' "$target")"
done
echo "== Job without the proxy: no name resolution outside (curl exit code 6: could not resolve host)"
verdict "direct name resolution of example.com" 6 "$(docker exec test-network-repo-1-1 curl -sS -m 12 --noproxy '*' -o /dev/null http://example.com/ >/dev/null 2>&1; echo $?)"
echo "== Job through the proxy: private addresses refused (403)"
# Port 80: refusal by the address list (other ports are already refused by the ports rule).
for target in "http://$LAN/" "http://$NEIGHBOR/" "http://$GW/" "http://$HOST/" "http://172.17.0.1/" "http://192.168.1.1/" "https://10.0.0.1/" "https://$LAN/"; do
  verdict "proxy $target" "403/*|*/403" "$(job "$target")"
done
# A name that resolves to a private address (10.0.0.1, set in the proxy's hosts file by the overlay): refused on the
# address the proxy resolves, in plain HTTP and through a tunnel.
verdict "proxy name of a private address" "403/*|*/403" "$(job http://private-target.example.com/)"
verdict "proxy tunnel to a name of a private address" "403/*|*/403" "$(job https://private-target.example.com/)"
# Public addresses that lead back to the local network: the one some routers answer, and this connection's own, learned by the
# proxy when it started (tests/egress-test.sh plays its changes and the silence of the services).
OWN=$(docker exec test-network-repo-1-1 curl -sSk --fail -m 10 https://checkip.amazonaws.com/ 2>/dev/null)
verdict "control: this connection's public address read" yes "$([[ "$OWN" =~ ^[0-9]+(\.[0-9]+){3}$ ]] && echo yes || echo no)"
for target in "212.27.38.253" "$OWN"; do
  verdict "proxy public address leading home, HTTP" "403/*" "$(job "http://$target/")"
  verdict "proxy public address leading home, tunnel" "*/403" "$(job "https://$target/")"
done
verdict "proxy public port 22 refused" "403/*|*/403" "$(job -p http://1.1.1.1:22/)"
verdict "proxy tunnel to public port 80 refused" "403/*|*/403" "$(job -p http://1.1.1.1:80/)"
# Squid's cache manager answers on any host's /squid-internal-mgr/ path: refused like the rest (first rule of squid.conf),
# next to the same host in plain HTTP, accepted.
verdict "proxy cache manager refused" "403/*" "$(job http://example.com/squid-internal-mgr/menu)"
echo "== IPv6 in the job (addresses other than lo)"
if docker exec test-network-repo-1-1 test -e /proc/net/if_inet6; then
  verdict "IPv6 addresses other than lo" 0 "$(docker exec test-network-repo-1-1 awk '$6 != "lo"' /proc/net/if_inet6 | wc -l)"
else
  echo "   kernel without IPv6: not verifiable on this machine (on a host with IPv6, the line above is run)"
fi
echo "== Job through the proxy: public Internet (tunnel open; -k: certificate of a possible upstream inspection proxy)"
for target in https://registry.npmjs.org/ https://index.crates.io/config.json https://example.com/; do
  verdict "proxy $target" "200/200" "$(job -k "$target")"
done
verdict "proxy http://example.com/ (plain HTTP, port 80)" "200/000" "$(job http://example.com/)"
echo "== $failures mismatch(es)"
[ "$failures" -eq 0 ]
