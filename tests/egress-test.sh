#!/usr/bin/env bash
# Replayable test of the egress proxy's start (images/egress/egress.pl), on a machine with Docker: the public address of the
# connection is learned, refused, followed when it changes, and the proxy does not start without it. The two services that give
# that address are played by tests/egress-fake.mjs, on a network whose addresses look public.
# Usage: tests/egress-test.sh   (IMAGE_EGRESS=<image> to test an already built image, otherwise images/egress is built here)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.."
[ -n "${IMAGE_EGRESS:-}" ] || { docker build -q -t runner-ci-egress:test images/egress >/dev/null || exit 2; IMAGE_EGRESS=runner-ci-egress:test; }
NODE=$(sed -n 's/^FROM \(node:[^ ]*\).*/\1/p' images/clock/Dockerfile)
CURL=$(sed -n 's/^ *image: \(curlimages[^ ]*\).*/\1/p' tests/compose-network-test.yml)
NAMES="subjectAltName=DNS:www.cloudflare.com,DNS:checkip.amazonaws.com"
NET=test-egress P=5.6.7   # an ordinary public range, only used inside this network
work=$(mktemp -d); chmod 755 "$work"
cleanup() { docker rm -f $NET-proxy $NET-services $NET-new $NET-job $NET-stop >/dev/null 2>&1; docker network rm $NET >/dev/null 2>&1; }
trap 'cleanup; rm -rf "$work"' EXIT
cleanup
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-74s expected %-9s obtained %-9s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
yes_no() { "$@" && echo yes || echo no; }
answer() { printf '%s\n' "$2" > "$work/$1.new" && chmod 644 "$work/$1.new" && mv "$work/$1.new" "$work/$1"; }
said() { docker logs "${2:-$NET-proxy}" 2>&1 | grep -cF "$1"; }
wait_said() { for _ in $(seq 60); do [ "$(said "$1")" -ge "${2:-1}" ] && return 0; sleep 0.5; done; return 1; }
get() { docker exec $NET-job curl -sSk -m 5 -o /dev/null -w '%{http_code}/%{http_connect}' "$@" 2>/dev/null; }
proxy() { # name address : the proxy with the hardening of docker-compose.yml, a question every 2 s
  docker run -d --name "$1" --network $NET --ip "$2" --read-only --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 256 -m 256m \
    --tmpfs /tmp --tmpfs /run --tmpfs /var/spool/squid --tmpfs /var/log/squid -e HOME_PERIOD=2 -v "$work/cert.pem:/etc/ssl/certs/ca-certificates.crt:ro" \
    --add-host "www.cloudflare.com:$P.50" --add-host "checkip.amazonaws.com:$P.50" --add-host "home.example.com:$P.60" "$IMAGE_EGRESS" >/dev/null || exit 2
}
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$work/key.pem" -out "$work/cert.pem" -subj /CN=test \
  -addext "$NAMES" >/dev/null 2>&1 || exit 2
chmod 644 "$work"/*.pem
docker network create --subnet $P.0/24 $NET >/dev/null || exit 2
fake() { docker run -d --name "$1" --network $NET --ip "$2" -v "$work:/work:ro" -v "$here/egress-fake.mjs:/fake.mjs:ro" "$NODE" node /fake.mjs >/dev/null || exit 2; }
fake $NET-services $P.50   # the two services; also an address of the Internet like any other
fake $NET-new $P.60        # the connection's address
docker run -d --name $NET-job --network $NET --entrypoint sleep -e http_proxy=http://$P.10:3128 -e https_proxy=http://$P.10:3128 "$CURL" 900 >/dev/null || exit 2

echo "== No valid answer: the proxy does not start"
answer www.cloudflare.com $'fl=1\nip=<html>'; answer checkip.amazonaws.com 192.168.1.1   # not an address; a private one
proxy $NET-proxy $P.10
wait_said "no valid answer from checkip.amazonaws.com"; wait_said "proxy not started"
verdict "address unknown: port closed" "000/000" "$(get "http://$P.50/")"
verdict "address unknown: said, once per service" "1 1 1" "$(said 'no valid answer from www.cloudflare.com') $(said 'no valid answer from checkip') $(said 'proxy not started')"
for bad in 5.6.7 5.6.7.060 5.6.7.260 "$P.60 5.6.7.61" 5.6.7.0/24 203.0.113.7; do
  answer checkip.amazonaws.com "$bad"; sleep 6
  verdict "answer \"$bad\" rejected" "000/000" "$(get "http://$P.50/")"
done
answer www.cloudflare.com $'500\nip=5.6.7.60'; sleep 6
verdict "address given with an error status rejected" "000/000" "$(get "http://$P.50/")"
echo "== One service answers: it is enough"
rm "$work/www.cloudflare.com"; answer checkip.amazonaws.com $P.60
wait_said "proxy started"; for _ in $(seq 40); do [ "$(get "http://$P.50/")" = 200/000 ] && break; sleep 0.5; done   # squid listens a moment after its launch
verdict "the rest of the Internet" "200/000" "$(get "http://$P.50/")"
verdict "the connection's address, HTTP" "403/000" "$(get "http://$P.60/")"
verdict "the connection's address, tunnel" "000/403" "$(get "https://$P.60/")"
verdict "a name that points to it" "403/000" "$(get http://home.example.com/)"
verdict "a name that points to it, tunnel" "000/403" "$(get https://home.example.com/)"
raw() { printf '%s HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n' "$1" | docker exec -i $NET-job nc -w 5 $P.10 3128 2>/dev/null | awk 'NR == 1 {print $2; exit}'; }   # curl would rewrite the address
verdict "a name that points to it, another port" "000/403" "$(get https://home.example.com:8443/)"
verdict "the address written in hexadecimal" 403 "$(raw 'GET http://0x0506073c/')"
verdict "the address written as one number, tunnel" 403 "$(raw 'CONNECT 84281148:443')"
verdict "the address inside an IPv6 one, tunnel" 403 "$(raw "CONNECT [::ffff:$P.60]:443")"
verdict "the router's own public address, HTTP" "403/000" "$(get http://212.27.38.253/)"
verdict "the router's own public address, tunnel" "000/403" "$(get https://212.27.38.253/)"
echo "== The two services disagree, then the address changes: every address seen is refused"
answer www.cloudflare.com $'fl=1\nip=5.6.7.61\nts=1'
wait_said "public address changed"; sleep 1
verdict "the address of the second service" "403/000" "$(get http://5.6.7.61/)"
docker exec $NET-job curl -sS -m 20 "http://$P.50/slow" > "$work/slow" 2>/dev/null & slow=$!
sleep 1; answer checkip.amazonaws.com $P.62; wait_said "public address changed" 2; sleep 1
verdict "the new address" "403/000" "$(get http://5.6.7.62/)"
verdict "the former address" "403/000" "$(get "http://$P.60/")"
wait $slow; verdict "a transfer open during the change goes to its end" "first last" "$(xargs < "$work/slow")"
rm "$work"/www.cloudflare.com "$work"/checkip.amazonaws.com; sleep 5
verdict "services silent afterwards: the Internet stays open" "200/000" "$(get "http://$P.50/")"
verdict "services silent afterwards: the address stays refused" "403/000" "$(get "http://$P.60/")"
verdict "no address of the home in the log, refusals included" "0 14 yes" "$(docker logs $NET-proxy 2>&1 | grep -cE '5\.6\.7\.6|home\.example|212\.27\.') $(said '(address that leads back to the local network)') $(yes_no test "$(said "http://$P.50/")" -gt 0)"
echo "== Certificate, stop and end"
answer www.cloudflare.com hang; answer checkip.amazonaws.com hang; sleep 3
began=$SECONDS; docker stop -t 9 $NET-proxy >/dev/null
verdict "stop during a question: clean" "0 yes" "$(docker inspect -f '{{.State.ExitCode}}' $NET-proxy) $(yes_no test $((SECONDS - began)) -lt 6)"
proxy $NET-stop $P.11; sleep 2; docker stop -t 9 $NET-stop >/dev/null
verdict "stop before the proxy has started: clean" 0 "$(docker inspect -f '{{.State.ExitCode}}' $NET-stop)"
docker rm -f $NET-stop >/dev/null
answer www.cloudflare.com "ip=$P.60"; answer checkip.amazonaws.com $P.60
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$work/other.key" -out "$work/cert.pem" -subj /CN=other >/dev/null 2>&1   # the proxy trusts another certificate than the services'
chmod 644 "$work/cert.pem"; proxy $NET-stop $P.11; sleep 4
verdict "services with an unknown certificate: not believed" 0 "$(said 'proxy started' $NET-stop)"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$work/key.pem" -out "$work/cert.pem" -subj /CN=other -addext "subjectAltName=DNS:other.example.com" >/dev/null 2>&1
chmod 644 "$work"/*.pem; docker rm -f $NET-stop >/dev/null; docker restart -t 0 $NET-services >/dev/null; proxy $NET-stop $P.11; sleep 4
verdict "services with a trusted certificate for another name: not believed" 0 "$(said 'proxy started' $NET-stop)"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$work/key.pem" -out "$work/cert.pem" -subj /CN=test -addext "$NAMES" >/dev/null 2>&1
chmod 644 "$work"/*.pem; docker rm -f $NET-stop >/dev/null; docker restart -t 0 $NET-services >/dev/null; proxy $NET-stop $P.11
for _ in $(seq 20); do [ "$(said 'proxy started' $NET-stop)" -gt 0 ] && break; sleep 0.5; done
docker exec $NET-stop perl -e 'opendir my $d, "/proc"; for (grep /^\d+$/, readdir $d) { open my $f, "<", "/proc/$_/comm" or next; kill 9, $_ if <$f> =~ /^squid/ }'
for _ in $(seq 20); do [ "$(docker inspect -f '{{.State.Running}}' $NET-stop)" = false ] && break; sleep 0.5; done
verdict "squid killed: the container ends in error, Docker restarts it" "exited 1" "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' $NET-stop)"
echo "== $failures mismatch(es)"
[ "$failures" -eq 0 ]
