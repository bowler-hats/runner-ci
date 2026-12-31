# Docker jobs of the runner-ci stack: each job runs in a virtual machine of its own (QEMU/KVM), started from a read-only disk
# and thrown away with everything the job did. The container around it has no privilege: /dev/kvm is the only device it gets.
# Build context: images/ (the runner's entrypoint and job-started hook are reused, not copied).
# Three parts: `guest`, the system of the virtual machine (kernel, Docker, runner, job tools); `disk`, that system as a disk
# image; and the final image, which only holds QEMU, the disk and the entrypoint.
# Bases: version and digest bumped together by Renovate.
FROM ghcr.io/actions/actions-runner:2.339.1@sha256:c42d2486c3e48af611257202bf1616cceaa916d5b56d5a1c84a5a138d206e84f AS upstream
# Same pruning as the runner image: no Kubernetes hooks, no Node headers, no Node older than 24. Its Alpine
# Node stays: here a job can run in an Alpine container (`container:`).
USER root
RUN mkdir /files \
 && cp -a /home/runner /files/runner \
 && cd /files/runner \
 && rm -rf k8s k8s-novolume externals/node*/include \
 && for d in externals/node[0-9]*; do v=${d##*/node}; [ "${v%%_*}" -ge 24 ] || rm -rf "$d"; done \
 && /home/runner/bin/Runner.Listener --version | tr -d '\r' | grep -xE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 > /files/version \
 && test -s /files/version

# Node and npm for the jobs (same image and digest as the clock's Node version, Debian build): Ubuntu's npm is years old.
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS node

# Names over HTTPS: the virtual machine's only way out is an HTTP proxy, which carries no DNS.
FROM adguard/dnsproxy:v0.87.1@sha256:96b6d2d336a5d530f59ada015b3090ab1b3492a0bf0c34528025e852347593a0 AS dnsproxy

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS guest
# The SBOM of the published image also lists this stage, whose files are otherwise hidden in the disk image.
ARG BUILDKIT_SBOM_SCAN_STAGE=true
ARG DEBIAN_FRONTEND=noninteractive
# REFRESH (the day, set by the CI): the packages are never older than the build day.
ARG REFRESH=none

# Kernel, init, Docker, transparent way out (redsocks), libraries of the runner and of Node (libatomic1, since Node 26), job tools.
# The tools are those of GitHub's runners that Docker jobs use. /tmp stays on the disk: tmp.mount would put it in memory.
RUN echo "build of ${REFRESH}" \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      linux-image-virtual systemd-sysv udev kmod iproute2 iptables redsocks sudo util-linux \
      docker.io docker-buildx docker-compose-v2 \
      libicu78 libssl3t64 libkrb5-3 zlib1g libstdc++6 libatomic1 \
      git jq curl wget ca-certificates gnupg openssl unzip zip xz-utils zstd file procps \
      python3 python3-pip python3-venv gh skopeo \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb /usr/share/doc/linux-* \
 && systemctl set-default multi-user.target \
 && systemctl disable redsocks.service \
 && systemctl mask tmp.mount getty@tty1.service serial-getty@ttyS0.service apt-daily.timer apt-daily-upgrade.timer dpkg-db-backup.timer \
      e2scrub_all.timer e2scrub_reap.service fstrim.timer motd-news.timer systemd-networkd.service systemd-networkd-wait-online.service
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=dnsproxy /opt/dnsproxy/dnsproxy /usr/local/bin/dnsproxy
# The job is root here if it wants to be, as on GitHub's own runners: the wall is the virtual machine, not the user.
RUN groupadd --gid 1001 runner && useradd --uid 1001 --gid 1001 --groups docker --create-home --shell /bin/bash runner \
 && echo 'runner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/runner && chmod 0440 /etc/sudoers.d/runner
COPY --from=upstream --chown=1001:1001 /files/runner /home/runner
COPY builder/guest/etc/ /etc/
COPY --chmod=0755 builder/guest/vm-network.sh builder/guest/vm-dns.sh builder/guest/vm-job.sh runner/job-started.sh /usr/local/bin/
# Docker Hub limits anonymous pulls per address: Google's public mirror first, for Docker and for the builders buildx creates.
COPY --chown=1001:1001 builder/guest/buildkitd.default.toml /home/runner/.docker/buildx/buildkitd.default.toml
RUN chown 1001:1001 /home/runner/.docker /home/runner/.docker/buildx \
 && systemctl enable vm-network.service vm-redsocks.service vm-dns.service vm-job.service docker.service

# That system as a disk image: ext4 without a journal (the disk lives one job), 40 GB seen by the job. The raw file never
# leaves this step: an image layer would store its holes as zeros.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS disk
ARG REFRESH=none
RUN echo "build of ${REFRESH}" && apt-get update && apt-get install -y --no-install-recommends e2fsprogs qemu-utils && rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,from=guest,target=/guest \
    mkdir -p /out \
 && truncate -s 40G /tmp/disk.raw \
 && mke2fs -q -t ext4 -O ^has_journal -m 0 -E lazy_itable_init=1 -L guest -d /guest /tmp/disk.raw \
 && qemu-img convert -f raw -O qcow2 -c -o compression_type=zstd /tmp/disk.raw /out/disk.qcow2 \
 && rm /tmp/disk.raw \
 && cp /guest/boot/vmlinuz-* /out/vmlinuz \
 && chmod 0644 /out/*

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd
ARG DEBIAN_FRONTEND=noninteractive
ARG REFRESH=none

# Virtual machine and its relay to the proxy
RUN echo "build of ${REFRESH}" \
 && apt-get update \
 && apt-get install -y --no-install-recommends qemu-system-x86 qemu-utils socat jq curl ca-certificates util-linux \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/*
RUN groupadd --gid 1001 runner && useradd --uid 1001 --gid 1001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin runner \
 && install -d -o 1001 -g 1001 -m 0700 /overlay
COPY --from=disk /out/ /opt/vm/
COPY --from=upstream /files/version /opt/vm/runner-version
COPY --chmod=0755 runner/entrypoint.sh builder/vm.sh /usr/local/bin/
# RUNNER_LAUNCH: the shared entrypoint starts vm.sh instead of the runner. No secret: names only.
ENV RUNNER_LAUNCH=vm
LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Docker jobs of runner-ci: one disposable virtual machine per job, in a container without privilege" \
      org.opencontainers.image.licenses="NOASSERTION"
# Starts as root long enough to read the token, then QEMU runs as the runner user (entrypoint).
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
