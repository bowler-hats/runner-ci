#!/usr/bin/env bash
# Contents of the runner image: what the audit removed stays out (Docker engine, sudo, Alpine Node, Node headers, bundled
# npm), what the jobs need stays in (runner that starts, bundled Node binary, job tools, Chrome, Rust and its target).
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
for t in git jq curl python3 pipx gcc make pkg-config gh setpriv zstd unzip xz google-chrome-stable; do
  verdict "$t present" yes "$(in_image "command -v $t")"
done
# Fonts: text measured by the jobs' rendering checks must match GitHub's runners, so each generic family resolves in the
# image as on this host when it is a GitHub runner (CI); elsewhere, only the fixed-width font is checked.
verdict "CSS monospace resolves to DejaVu Sans Mono (0.6 em per character)" "DejaVu Sans Mono" "$(docker run --rm --network none --entrypoint fc-match "$image" -f '%{family[0]}' monospace 2>/dev/null)"
if [ "${GITHUB_ACTIONS:-}" = true ] && command -v fc-match >/dev/null; then
  for f in monospace sans-serif serif; do
    verdict "$f resolves as on GitHub's runner" "$(fc-match -f '%{family[0]}' "$f")" "$(docker run --rm --network none --entrypoint fc-match "$image" -f '%{family[0]}' "$f" 2>/dev/null)"
  done
fi
verdict "Rust 1.97.0 default, wasm32v1-none target" yes "$(in_image 'rustc --version | grep -q "^rustc 1.97.0" && rustup target list --installed | grep -qx wasm32v1-none')"

echo "== Size (information; the compressed size against the previous release is read from GHCR by the publish job)"
docker image inspect --format '{{.Size}}' "$image" | awk '{printf "this image: %.2f GB uncompressed\n", $1 / 1e9}'
docker run --rm --network none --entrypoint du "$image" -sm /opt/runner-image | awk '{print "runner copied to the work folder at each start: " $1 " MB"}'
[ "$failures" -eq 0 ]
