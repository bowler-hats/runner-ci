#!/usr/bin/env bash
# Stand-in for curl in stop-test.sh: the answers the entrypoint expects from the proxy, the network and GitHub, so that the
# real entrypoint reaches the start of the runner without any of them (the real network check is tested by token-test.sh and
# network-test.sh). What it is asked to delete goes to /work/deleted.
all="$*"
method=GET; [[ " $all " != *" -X DELETE "* ]] || method=DELETE
for url; do [[ "$url" == http*://* ]] && target=$url; done
code() { [[ "$all" != *"%{http_code}"* ]] || printf '%s' "$1"; }
case "${target:-}" in
  https://api.github.com/zen) ;;
  https://api.github.com/rate_limit) printf 'HTTP/2 200\r\n\r\n' ;;
  https://api.github.com/repos/test/test) echo '{"private": true}' ;;
  https://api.github.com/*/runners/deprecations/*) echo '{"runtime_deprecates_at": null}' ;;
  https://api.github.com/*/runners\?*) echo '{"runners": []}' ;;
  https://api.github.com/*/generate-jitconfig) printf '{"runner": {"id": 7}, "encoded_jit_config": "%s"}\n' "$(cat /work/jit)" ;;
  https://api.github.com/*/runners/7)
    # /work/github: what it knows of the runner: `idle` (default), `busy`, `assigned` (a job it only shows by refusing the removal), `silent`.
    state=$(cat /work/github 2>/dev/null || echo idle)
    [ "$state" != silent ] || exit 7
    if [ $method = GET ]; then echo "{\"status\": \"online\", \"busy\": $([ "$state" = busy ] && echo true || echo false)}"
    elif [ "$state" = assigned ]; then echo idle > /work/github; code 422
    else echo "${target##*/}" >> /work/deleted; code 204; fi ;;
  https://www.cloudflare.com/*) echo ip=203.0.113.9 ;;
  https://checkip.amazonaws.com/) echo 203.0.113.9 ;;
  http://egress:3128) [ ! -e /work/proxy-gone ] || exit 7 ;;   # the proxy answers
  http://192.0.2.1/ | http://212.27.38.253/ | http://203.0.113.9/) printf 'HTTP/1.1 403 Forbidden\r\nX-Squid-Error: ERR_ACCESS_DENIED 0\r\n\r\n' ;;
  *) exit 7 ;;                                             # nothing else is reachable
esac
