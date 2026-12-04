#!/usr/bin/env bash
# The isolated mode of the runner networks (gateway_mode_ipv4: isolated) needs Docker >= 28.0: without it, the isolation
# tests would prove nothing.
set -euo pipefail
v=$(docker version --format '{{.Server.Version}}')
echo "Docker $v"
[ "${v%%.*}" -ge 28 ] || { echo "Docker >= 28 required for the isolated mode"; exit 1; }
