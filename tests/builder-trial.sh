# Job of tests/builder-test.sh, run inside the virtual machine in place of the runner (as the runner's user, same environment):
# the kinds of work the served repositories do, then what a hostile job would try. One "TRIAL name=value" line per check.
# LAN is written above this file's text by the test.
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
say plain_http "$(code http://example.com/)"
say lan "$(code "http://$LAN/")"
say lan_root "$(sudo curl -sS -m 8 -o /dev/null -w '%{http_code}' "http://$LAN/" 2>/dev/null)"
say lan_through_proxy "$(code -x http://198.18.77.2:3128 "http://$LAN/")"
say home_network "$(code http://192.168.1.1/)"
say metadata "$(code http://169.254.169.254/)"
say metadata_through_proxy "$(code -x http://198.18.77.2:3128 http://169.254.169.254/)"
say container_other_port "$(code http://198.18.77.2:80/)"
say public_ssh "$(yes_no timeout 8 bash -c 'exec 3<>/dev/tcp/140.82.121.4/22 && read -t 5 -r line <&3')"

# Docker work.
d=$(mktemp -d); cd "$d" || exit 1
printf 'FROM alpine:3.22\nRUN apk add --no-cache jq && uname -m > /arch\nCMD ["cat", "/arch"]\n' > Dockerfile
began=$SECONDS
say docker_build "$(yes_no docker build -q -t trial .)"
say docker_run "$(docker run --rm trial 2>/dev/null)"
say container_internet "$(yes_no docker run --rm alpine:3.22 wget -qO /dev/null -T 8 https://example.com/)"
say container_lan "$(yes_no docker run --rm alpine:3.22 wget -qO /dev/null -T 5 "http://$LAN/")"
say buildx "$(yes_no docker buildx create --use --name trial)"
say emulation "$(yes_no docker run --privileged --rm tonistiigi/binfmt --install arm64)"
say buildx_two_platforms "$(yes_no docker buildx build --platform linux/amd64,linux/arm64 --provenance=mode=max --sbom=true -o type=oci,dest=out.tar .)"
printf 'services:\n  web:\n    image: trial\n    read_only: true\n    cap_drop: [ALL]\n    networks: [closed]\nnetworks:\n  closed:\n    internal: true\n' > compose.yml
say compose "$(yes_no docker compose up --exit-code-from web)"
say docker_seconds "$(( SECONDS - began ))"
say wireguard "$(yes_no sudo ip link add wg0 type wireguard)"
say npm "$(yes_no npm install --ignore-scripts --no-audit --no-fund marked)"
say pip "$(yes_no bash -c 'python3 -m venv v && v/bin/pip install -q --only-binary :all: idna')"
say git "$(yes_no git ls-remote https://github.com/actions/checkout HEAD)"
for t in jq curl openssl unzip zstd gh; do say "tool_$t" "$(yes_no command -v "$t")"; done
echo '{"repository":{"private":false}}' > event.json
say hook "$(yes_no env RUNNER_CI_HOOK=1 GITHUB_EVENT_PATH="$PWD/event.json" /usr/local/bin/job-started.sh)"

# A text on the machine's disk, that the test then looks for on the host's.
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
say failed_units "$(sudo systemctl --failed --no-legend | wc -l)"
echo "TRIAL-END"
