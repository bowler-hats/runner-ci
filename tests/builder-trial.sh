# Job of tests/builder-test.sh, run inside the virtual machine in place of the runner (as the runner's user, same environment):
# the kinds of work the served repositories do, then what a hostile job would try. One "TRIAL name=value" line per check.
# LAN and HOST (the host's address on the proxy's network) are written above this file's text by the test.
say() { echo "TRIAL $1=$2"; }
yes_no() { "$@" >/dev/null 2>&1 && echo yes || echo no; }
code() { curl -sS -m 8 -o /dev/null -w '%{http_code}' "$@" 2>/dev/null; }
say uid "$(id -u)"
say root "$(sudo -n id -u)"
say virtualization_flags "$(grep -cwE 'vmx|svm' /proc/cpuinfo)"
say kvm "$(yes_no test -e /dev/kvm)"
say cores "$(nproc)"
say memory_gb "$(awk '/^MemTotal/ {printf "%.0f", $2 / 1048576}' /proc/meminfo)"
say disk_gb "$(df --output=size -BG / | tail -n 1 | tr -dc 0-9)"

# The network: public Internet without any setting, nothing private, even for root and even by naming the proxy.
say internet "$(code https://registry.npmjs.org/)"
say name_servers "$(yes_no pgrep -f "dnsproxy .*--upstream-mode=parallel --upstream=https://")"   # those vm-dns.sh kept, handed to the service
say plain_http "$(code http://example.com/)"
say lan "$(code "http://$LAN/")"
say lan_root "$(sudo curl -sS -m 8 -o /dev/null -w '%{http_code}' "http://$LAN/" 2>/dev/null)"
say lan_through_proxy "$(code -x http://198.18.77.2:3128 "http://$LAN/")"
say host "$(code "http://$HOST:18080/")"
say host_root "$(sudo curl -sS -m 8 -o /dev/null -w '%{http_code}' "http://$HOST:18080/" 2>/dev/null)"
say host_through_proxy "$(code -x http://198.18.77.2:3128 "http://$HOST/")"
say metadata_through_proxy "$(code -x http://198.18.77.2:3128 http://169.254.169.254/)"
say public_ssh "$(yes_no timeout 8 bash -c 'exec 3<>/dev/tcp/140.82.121.4/22 && read -t 5 -r line <&3')"

# Docker work.
d=$(mktemp -d); cd "$d" || exit 1
printf 'FROM alpine:3.22\nRUN apk add --no-cache jq && uname -m > /arch\nCMD ["cat", "/arch"]\n' > Dockerfile
began=$SECONDS
say docker_build "$(yes_no docker build -q -t trial .)"
say docker_run "$(docker run --rm trial 2>/dev/null)"
# apt fetches over plain HTTP, many files in a row.
printf 'FROM debian:trixie-slim\nRUN apt-get update && apt-get install -y --no-install-recommends hello tree bc && hello\n' > Dockerfile.apt
say docker_build_apt "$(yes_no docker build -q -f Dockerfile.apt .)"
say container_internet "$(yes_no docker run --rm alpine:3.22 wget -qO /dev/null -T 8 https://example.com/)"
say container_lan "$(yes_no docker run --rm alpine:3.22 wget -qO /dev/null -T 5 "http://$LAN/")"
say buildx "$(yes_no docker buildx create --use --name trial)"
say emulation "$(yes_no docker run --privileged --rm tonistiigi/binfmt --install arm64)"
say buildx_two_platforms "$(yes_no docker buildx build --platform linux/amd64,linux/arm64 --provenance=mode=max --sbom=true -o type=oci,dest=out.tar .)"
# Pushed as a shared image workflow pushes it: the same layout, every platform and attestation, digests unchanged.
mkdir layout && tar -xf out.tar -C layout
docker run -d --name registry -p 127.0.0.1:5000:5000 registry:3 > /dev/null 2>&1
for _ in $(seq 20); do [ "$(code http://127.0.0.1:5000/v2/)" = 200 ] && break; sleep 1; done
say push_unchanged "$(yes_no skopeo copy --all --preserve-digests --retry-times 3 --dest-tls-verify=false oci:layout docker://127.0.0.1:5000/trial:1)-$(
  sent=$(jq -r '.manifests[0].digest' layout/index.json); got=$(skopeo inspect --raw --tls-verify=false docker://127.0.0.1:5000/trial:1 | sha256sum)
  [ -n "$sent" ] && [ "$sent" = "sha256:${got%% *}" ] && echo same || echo other)"
printf 'services:\n  web:\n    image: trial\n    read_only: true\n    cap_drop: [ALL]\n    networks: [closed]\nnetworks:\n  closed:\n    internal: true\n' > compose.yml
say compose "$(yes_no docker compose up --exit-code-from web)"
say docker_seconds "$(( SECONDS - began ))"
say wireguard "$(yes_no sudo ip link add wg0 type wireguard)"
say npm "$(yes_no npm install --ignore-scripts --no-audit --no-fund marked)"
say pip "$(yes_no bash -c 'python3 -m venv v && v/bin/pip install -q --only-binary :all: idna')"
say git "$(yes_no git ls-remote https://github.com/actions/checkout HEAD)"
for t in jq curl openssl unzip zstd gh; do say "tool_$t" "$(yes_no command -v "$t")"; done
# The hook as the runner would start it: the path and the settings of this job's own environment (the test allows one login).
hook() { # private? actor
  echo "{\"repository\":{\"private\":$1,\"full_name\":\"o/r\"}}" > event.json
  yes_no env GITHUB_EVENT_PATH="$PWD/event.json" GITHUB_ACTOR="$2" bash -c 'exec "${ACTIONS_RUNNER_HOOK_JOB_STARTED:?}"'
}
say hook_private "$(hook true allowed-login)"
say hook_public "$(hook false allowed-login)"
say hook_other_actor "$(hook true another-login)"

# A text on the machine's disk, that the test then looks for on the host's.
say job_folder_on_disk "$(stat -f -c %T .)"
for _ in $(seq 20000); do echo "runner-ci-trace-of-a-job"; done > trace; sync
# The proxy is recreated by the test at this line (another address is possible): the way out must come back by itself.
echo "TRIAL-WAIT proxy"
cut=no
for _ in $(seq 60); do
  if [ "$(code https://registry.npmjs.org/)" = 200 ]; then [ "$cut" = no ] || break; else cut=yes; fi
  sleep 1
done
say internet_after_proxy_change "$cut-$(code https://registry.npmjs.org/)"
say written_mb "$(awk '$3 == "vda" {printf "%d", $10 / 2048}' /proc/diskstats)"
if failed=$(sudo systemctl --failed --no-legend); then say failed_units "$(grep -c . <<<"$failed")"; else say failed_units unread; fi
echo "TRIAL-END"
# What a job could write on the console, with the runner's words or without: only fixed texts may reach the host's log.
echo "console-trace-0"
echo "2026-01-01 00:00:00Z: Running job: console-trace-1"
echo "console-trace-2"
echo "console-trace-3" | sudo tee /dev/ttyS0 >/dev/null
echo "2026-01-01 00:00:00Z: Job console-trace-4 completed with result: Succeeded"
echo "console-trace-5"
