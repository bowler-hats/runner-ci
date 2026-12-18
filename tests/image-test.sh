#!/usr/bin/env bash
# Contents of the runner image: what the audit removed stays out (Docker engine, sudo, Alpine Node, Node headers, bundled
# npm), what the jobs need stays in (runner that starts, bundled Node binary, job tools, Chromium, Rust and its target).
# Then its size (information, not a verdict). Run from the repository root (reads images/runner/Dockerfile).
# Usage: tests/image-test.sh <runner image>
set -uo pipefail
image=${1:?runner image}
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-58s expected %-4s obtained %-4s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
# none PATH...: true only when no path (globs expanded in the image) exists; each one is checked on its own.
NONE='none() { local p; for p in "$@"; do [ -e "$p" ] && return 1; done; return 0; }'
in_image() { docker run --rm --network none --entrypoint bash "$image" -c "$NONE; $1" >/dev/null 2>&1 && echo yes || echo no; }

echo "== Removed"
for b in dockerd containerd runc docker sudo; do verdict "$b absent" yes "$(in_image "! command -v $b && none /usr/bin/$b /usr/local/bin/$b /usr/sbin/$b")"; done
r=/opt/runner-image/externals
verdict "no Alpine build of Node in the runner folder" yes "$(in_image "none $r/node*_alpine")"
verdict "no bundled Node older than 24" yes "$(in_image "for d in $r/node[0-9]*; do [ \"\${d##*/node}\" -ge 24 ] || exit 1; done")"
verdict "bundled node24 present" yes "$(in_image "test -x $r/node24/bin/node")"
verdict "no Node headers" yes "$(in_image "none $r/node*/include")"
verdict "no bundled npm, npx or corepack" yes "$(in_image "none $r/node*/bin/npm $r/node*/bin/npx $r/node*/bin/corepack $r/node*/lib/node_modules/npm $r/node*/lib/node_modules/corepack")"
verdict "no Kubernetes hooks" yes "$(in_image 'none /opt/runner-image/k8s /opt/runner-image/k8s-novolume')"

echo "== Kept"
verdict "runner (Runner.Listener, run.sh)" yes "$(in_image 'test -x /opt/runner-image/bin/Runner.Listener && test -x /opt/runner-image/run.sh')"
verdict "job-started hook executable, refuses a public repository" yes "$(in_image 'test -x /usr/local/bin/job-started.sh && echo "{\"repository\":{\"private\":false}}" > /tmp/e.json && { out=$(RUNNER_CI_HOOK=1 GITHUB_EVENT_PATH=/tmp/e.json /usr/local/bin/job-started.sh); test $? -ne 0; } && grep -q "public repository" <<<"$out"')"
verdict "job-started hook owned by root, mode 755 (the job user cannot change it)" "0 755" "$(docker run --rm --network none --entrypoint stat "$image" -c '%u %a' /usr/local/bin/job-started.sh 2>/dev/null)"
verdict "bundled Node binaries run (Node 24 or newer)" yes "$(in_image 'for n in /opt/runner-image/externals/node[0-9]*/bin/node; do v=$("$n" --version) && m=${v#v} && [ "${m%%.*}" -ge 24 ] || exit 1; done')"
# The .NET runner itself starts on this base (as the job user), and is the version the Dockerfile copies (it prints its
# version, then a log line).
want=$(sed -n 's/^FROM ghcr\.io\/actions\/actions-runner:\([0-9.]*\)@.*/\1/p' images/runner/Dockerfile)
got=$(docker run --rm --network none --user 1001 --entrypoint /opt/runner-image/bin/Runner.Listener "$image" --version 2>/dev/null | tr -d '\r' | grep -xE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)
verdict "Runner.Listener --version runs (${want:-?})" "${want:-?}" "${got:-none}"
verdict "runner folder owned by uid 1001" yes "$(in_image 'test "$(stat -c %u /opt/runner-image/bin/Runner.Listener)" = 1001')"
verdict "runner user uid 1001" yes "$(in_image 'test "$(id -u runner)" = 1001')"
for t in git jq curl python3 pipx gcc make pkg-config gh setpriv zstd unzip xz chromium; do
  verdict "$t present" yes "$(in_image "command -v $t")"
done
# Virtual screen for checks behind a noVNC page: Xvnc starts, as the runner user and without the network, on localhost only.
verdict "Xvnc starts (localhost only)" yes "$(in_image 'command -v Xvnc && { Xvnc :99 -localhost -rfbport 5999 -SecurityTypes None & p=$!; sleep 2; kill -0 $p; }')"
# Browser: Chromium, never Google Chrome (public image: Google's terms allow no redistribution of Chrome), from Linux
# Mint's archive and nothing else of it, launched through CHROME as the jobs do (passed by the entrypoint).
verdict "no Google Chrome (no google-chrome, /opt/google, Google apt source)" yes "$(in_image '! command -v google-chrome && ! dpkg -s google-chrome-stable >/dev/null 2>&1 && none /opt/google /etc/apt/sources.list.d/google-chrome.list /etc/apt/sources.list.d/google-chrome.sources /etc/apt/keyrings/google-chrome.asc')"
verdict "CHROME is the Chromium binary and runs" yes "$(in_image 'test "$CHROME" = /usr/lib/chromium/chromium && "$CHROME" --version | grep -q "^Chromium "')"
verdict "CHROME passed to the jobs by the entrypoint" yes "$(in_image 'grep -q "CHROME=\"\${CHROME:-}\"" /usr/local/bin/entrypoint.sh')"
verdict "Mint's archive signed by 302F0738F465C1535761F965A6616109451BBBF2" yes "$(in_image 'gpg --show-keys --with-colons /etc/apt/keyrings/linuxmint.asc | grep -qx "fpr:::::::::302F0738F465C1535761F965A6616109451BBBF2:"')"
verdict "only chromium installed from Linux Mint" "chromium" "$(docker run --rm --network none --entrypoint dpkg-query "$image" -W -f '${Package} ${Version}\n' 2>/dev/null | awk '/linuxmint|mint[0-9]/{print $1}' | sort | tr '\n' ' ' | sed 's/ $//')"
verdict "Chromium third-party notices present" yes "$(in_image 'grep -q "The Chromium Project" /usr/share/doc/chromium/THIRD_PARTY_NOTICES.html')"
verdict "Chromium sandbox helper not setuid" yes "$(in_image 'test ! -u /usr/lib/chromium/chrome-sandbox')"
# Fonts: the jobs' rendering checks measure text in Chrome, so Chrome must measure it as on the GitHub-hosted runner the
# served repositories fall back to. FONT_REFERENCE: widths measured there (CI job fonts-reference, tools/font-widths.sh);
# required in CI, printed only elsewhere. Without a Latin fixed-width font, monospace fell back to a half-width CJK font.
verdict "CSS monospace resolves to DejaVu Sans Mono (0.6 em per character)" "DejaVu Sans Mono" "$(docker run --rm --network none --entrypoint fc-match "$image" -f '%{family[0]}' monospace 2>/dev/null)"
widths=$(tools/font-widths.sh "$image" 2>/dev/null || echo none)
echo "widths in Chrome, this image: $widths"
if [ -n "${FONT_REFERENCE:-}" ]; then
  echo "widths in Chrome, GitHub-hosted reference: $FONT_REFERENCE"
  for f in monospace bold-monospace sans-serif serif system-ui; do
    want=$(tr ' ' '\n' <<<"$FONT_REFERENCE" | sed -n "s/^$f=//p"); got=$(tr ' ' '\n' <<<"$widths" | sed -n "s/^$f=//p")
    verdict "text width in $f as on GitHub's runner (px)" "${want:-none}" "${got:-none}"
  done
elif [ "${GITHUB_ACTIONS:-}" = true ]; then
  verdict "font reference from GitHub's runner (FONT_REFERENCE)" set missing
fi
verdict "Rust 1.97.0 default, wasm32v1-none target" yes "$(in_image 'rustc --version | grep -q "^rustc 1.97.0" && rustup target list --installed | grep -qx wasm32v1-none')"

echo "== Size (information; the compressed size against the previous release is read from GHCR after the publication (CI job deploy-files))"
docker image inspect --format '{{.Size}}' "$image" | awk '{printf "this image: %.2f GB uncompressed\n", $1 / 1e9}'
docker run --rm --network none --entrypoint du "$image" -sm /opt/runner-image | awk '{print "runner copied to the work folder at each start: " $1 " MB"}'
[ "$failures" -eq 0 ]
