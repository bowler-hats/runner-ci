#!/usr/bin/env bash
# Names over HTTPS (the egress proxy carries no DNS). dnsproxy takes a refusal for an answer, and a public server may refuse a
# whole country (Quad9 has refused France since November 2026): each server is asked for a real name first, and only those that
# answer are kept, all of them when none does. A server left out is named on the console, before the job.
# vm-dns.sh SERVER... : writes the servers kept where vm-dns.service reads them.
set -uo pipefail
# The question "github.com, IPv4 address", as DNS over HTTPS carries it; the answer's fourth byte ends with its code, 0 for none.
question=AAABAAABAAAAAAAABmdpdGh1YgNjb20AAAEAAQ
answers() {
  local code
  code=$(curl -sS --fail -m 3 --retry 1 --retry-connrefused "$1?dns=$question" 2>/dev/null | od -An -tu1 -j3 -N1) || return 1
  [ -n "$code" ] && (( (code & 15) == 0 ))
}
kept=() left=()
for server in "$@"; do if answers "$server"; then kept+=("$server"); else left+=("$server"); fi; done
[ ${#left[@]} -eq 0 ] || echo "builder: name servers that do not answer: ${left[*]}" > "${CONSOLE:-/dev/console}"
[ ${#kept[@]} -gt 0 ] || kept=("$@")
echo "SERVERS=$(printf -- '--upstream=%s ' "${kept[@]}")" > "${OUT:-/run/vm-dns.env}"
