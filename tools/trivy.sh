#!/usr/bin/env bash
# Trivy on local images, without lending the Docker socket to the scanner (Trivy image pinned by digest, TRIVY_IMAGE):
# each image is exported as an archive and mounted read-only. Fails on a CRITICAL vulnerability that has a fix; HIGH and
# critical ones are listed in the log. TRIVY_SARIF=<folder>: one SARIF report per image, without failing.
# The scanner runs as the calling user, so that its cache and reports stay removable by the script and the job.
# Usage: tools/trivy.sh <image>...
set -euo pipefail
: "${TRIVY_IMAGE:?TRIVY_IMAGE: Trivy image pinned by version and digest (CI workflow)}"
workdir=$(mktemp -d); trap 'rm -rf "$workdir"' EXIT
mkdir -p "$workdir/cache"
failures=0; n=0
for image in "$@"; do
  n=$((n + 1)); docker save -o "$workdir/image.tar" "$image"
  trivy() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$workdir/image.tar:/image.tar:ro" -v "$workdir/cache:/cache" -v "$PWD:/out" \
    "$TRIVY_IMAGE" image --cache-dir /cache --quiet --input /image.tar "$@"; }
  echo "== $image"
  if [ -n "${TRIVY_SARIF:-}" ]; then
    mkdir -p "$TRIVY_SARIF"
    trivy --format sarif --output "/out/$TRIVY_SARIF/image-$n.sarif" --severity HIGH,CRITICAL
    continue
  fi
  trivy --severity HIGH,CRITICAL --format table || true
  trivy --severity CRITICAL --ignore-unfixed --exit-code 1 --format table >/dev/null || { echo "MISMATCH: critical vulnerability fixed upstream in $image"; failures=$((failures + 1)); }
done
[ "$failures" -eq 0 ]
