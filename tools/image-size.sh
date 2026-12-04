#!/usr/bin/env bash
# Compressed size (config and layers, linux/amd64) of a public image on GHCR, read from its manifest: nothing is pulled.
# Usage: tools/image-size.sh <owner/name> <tag>
set -euo pipefail
name=${1:?owner/name}; tag=${2:?tag}; registry=${REGISTRY:-https://ghcr.io}
accept='application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
token=$(curl -fsS "$registry/token?scope=repository:$name:pull" | jq -r .token)
manifest() { curl -fsS -H "Authorization: Bearer $token" -H "Accept: $accept" "$registry/v2/$name/manifests/$1"; }
m=$(manifest "$tag")
if jq -e 'has("manifests")' <<<"$m" >/dev/null; then
  digest=$(jq -r '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")][0].digest // empty' <<<"$m")
  [ -n "$digest" ] || { echo "$name:$tag: no linux/amd64 image" >&2; exit 1; }
  m=$(manifest "$digest")
fi
jq -r '[.config.size] + [.layers[].size] | add | "\(. / 1e6 | round) MB compressed"' <<<"$m"
