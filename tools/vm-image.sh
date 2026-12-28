#!/usr/bin/env bash
# The system of the builder's virtual machine, read from the disk inside a builder image and loaded as a local Docker image:
# Trivy does not see inside a disk image, and this scans the disk that is published, not a rebuild of it. Needs sudo (loop mount).
# Usage: tools/vm-image.sh <builder image> <name of the image to load>
set -euo pipefail
image=${1:?builder image}; name=${2:?name of the image to load}
dir=$(mktemp -d); trap 'sudo umount "$dir/root" 2>/dev/null || true; sudo rm -rf "$dir"' EXIT
mkdir "$dir/root"
docker run --rm --network none --user "$(id -u):$(id -g)" -v "$dir:/out" --entrypoint qemu-img "$image" \
  convert -O raw /opt/vm/disk.qcow2 /out/disk.raw   # 40 GB seen, about 1.5 GB written: the holes stay holes
sudo mount -o ro,loop "$dir/disk.raw" "$dir/root"
sudo tar -C "$dir/root" -c . | docker import - "$name" >/dev/null
echo "$name loaded from the disk of $image"
