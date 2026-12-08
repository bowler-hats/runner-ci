#!/usr/bin/env bash
# Trivy on local images, without lending the Docker socket to the scanner (Trivy image pinned by digest, TRIVY_IMAGE):
# each image is exported as an archive and mounted read-only. Fails on a CRITICAL vulnerability that has a fix; HIGH and
# critical ones are listed in the log. TRIVY_SARIF=<folder>: one SARIF report per image (findings that have a fix),
# named after the image without registry, tag or digest (`<folder>/runner-ci.sarif`), failing only if Trivy
# itself fails on an image (the others are still scanned). Findings that cannot concern the stack are left out by
# tools/trivy-ignore.rego, each with its reason.
# The scanner runs as the calling user, so that its cache and reports stay removable by the script and the job.
# Usage: tools/trivy.sh <image>...
set -euo pipefail
: "${TRIVY_IMAGE:?TRIVY_IMAGE: Trivy image pinned by version and digest (CI workflow)}"
policy="$(cd "$(dirname "$0")" && pwd)/trivy-ignore.rego"
workdir=$(mktemp -d); trap 'rm -rf "$workdir"' EXIT
mkdir -p "$workdir/cache"
failures=0
for image in "$@"; do
  docker save -o "$workdir/image.tar" "$image"
  name=${image##*/}; name=${name%%[:@]*}   # SARIF report name, uploaded by name in the weekly scan (CI workflow)
  trivy() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$workdir/image.tar:/image.tar:ro" -v "$workdir/cache:/cache" -v "$PWD:/out" -v "$policy:/ignore.rego:ro" \
    "$TRIVY_IMAGE" image --cache-dir /cache --quiet --ignore-policy /ignore.rego --input /image.tar "$@"; }
  echo "== $image"
  if [ -n "${TRIVY_SARIF:-}" ]; then
    mkdir -p "$TRIVY_SARIF"
    trivy --format sarif --output "/out/$TRIVY_SARIF/$name.sarif" --severity HIGH,CRITICAL --ignore-unfixed \
      || { echo "MISMATCH: Trivy failed on $image"; failures=$((failures + 1)); }
    continue
  fi
  trivy --severity HIGH,CRITICAL --format table || true
  trivy --severity CRITICAL --ignore-unfixed --exit-code 1 --format table >/dev/null || { echo "MISMATCH: critical vulnerability fixed upstream in $image"; failures=$((failures + 1)); }
done
[ "$failures" -eq 0 ]
