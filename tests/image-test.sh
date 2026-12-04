#!/usr/bin/env bash
# Contents of the runner image: what the audit removed stays out (Docker engine, sudo, Alpine Node, Node headers, bundled
# npm), what the jobs need stays in (runner, bundled Node binary, job tools, Chrome, Rust and its target). Then its size,
# next to the image of the latest release when there is one (information, not a verdict).
# Usage: tests/image-test.sh <runner image>
set -uo pipefail
image=${1:?runner image}
failures=0
verdict() { # label expected obtained
  local ok=no; [ "$2" = "$3" ] && ok=yes || failures=$((failures + 1))
  printf '%-58s expected %-4s obtained %-4s %s\n' "$1" "$2" "$3" "$([ $ok = yes ] && echo ok || echo MISMATCH)"
}
in_image() { docker run --rm --network none --entrypoint bash "$image" -c "$1" >/dev/null 2>&1 && echo yes || echo no; }

echo "== Removed"
for b in dockerd containerd runc docker sudo; do verdict "$b absent" yes "$(in_image "! command -v $b && ! ls /usr/bin/$b /usr/local/bin/$b")"; done
verdict "no Alpine build of Node in the runner folder" yes "$(in_image '! ls -d /opt/runner-image/externals/node*_alpine')"
verdict "no Node headers" yes "$(in_image '! ls -d /opt/runner-image/externals/node*/include')"
verdict "no bundled npm, npx or corepack" yes "$(in_image '! ls /opt/runner-image/externals/node*/bin/{npm,npx,corepack} /opt/runner-image/externals/node*/lib/node_modules/npm')"
verdict "no Kubernetes hooks" yes "$(in_image '! ls -d /opt/runner-image/k8s /opt/runner-image/k8s-novolume')"

echo "== Kept"
verdict "runner (Runner.Listener, config.sh)" yes "$(in_image 'test -x /opt/runner-image/bin/Runner.Listener && test -x /opt/runner-image/config.sh')"
verdict "bundled Node binary runs" yes "$(in_image 'n=$(ls -d /opt/runner-image/externals/node* | grep -E "/node[0-9]+$" | sort -V | tail -n 1) && "$n/bin/node" --version')"
verdict "runner folder owned by uid 1001" yes "$(in_image 'test "$(stat -c %u /opt/runner-image/bin/Runner.Listener)" = 1001')"
verdict "runner user uid 1001" yes "$(in_image 'test "$(id -u runner)" = 1001')"
for t in git jq curl python3 pipx gcc make pkg-config gh setpriv zstd unzip xz google-chrome-stable; do
  verdict "$t present" yes "$(in_image "command -v $t")"
done
verdict "Rust 1.97.0 default, wasm32v1-none target" yes "$(in_image 'rustc --version | grep -q "^rustc 1.97.0" && rustup target list --installed | grep -qx wasm32v1-none')"

echo "== Size"
size() { docker image inspect --format '{{.Size}}' "$1" 2>/dev/null | awk '{printf "%.2f GB", $1 / 1e9}'; }
echo "this image: $(size "$image") uncompressed"
latest=$(git describe --tags --abbrev=0 2>/dev/null || true)
if [ -n "$latest" ] && docker pull -q "ghcr.io/bowler-hats/runner-ci:${latest#v}" >/dev/null 2>&1; then
  echo "release $latest: $(size "ghcr.io/bowler-hats/runner-ci:${latest#v}") uncompressed"
fi
[ "$failures" -eq 0 ]
