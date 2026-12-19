# Image of the self-hosted GitHub Actions runner: the official runner files on a plain .NET base, plus the job tools,
# installed here once and for all; at runtime, the container has no sudo and no right to install (no-new-privileges).
# Built in stages: the official image only provides the runner folder (pruned), not its Docker engine (the jobs have no
# Docker) nor its sudo rule. Bases: version and digest bumped together by Renovate (dockerfile manager).
FROM ghcr.io/actions/actions-runner:2.339.1@sha256:c42d2486c3e48af611257202bf1616cceaa916d5b56d5a1c84a5a138d206e84f AS upstream

# Runner folder kept: the runner, its .NET runtime, and the bundled Node 24 or newer as bare binaries (node12/16/20
# actions run on Node 24: by default since June 2026, always since Node 20 was removed from GitHub's runners on
# 2026-09-23; the runner's own Node use is on Node 24 since 2.338.0). Dropped: bundled Node older than 24, Alpine builds of Node,
# Node headers, bundled npm and corepack (the runner never calls them, the jobs install their own Node with setup-node),
# the Kubernetes container hooks.
FROM upstream AS runner-files
USER root
RUN cd /home/runner \
 && rm -rf k8s k8s-novolume externals/node*_alpine externals/node*/include \
 && for d in externals/node[0-9]*; do [ "${d##*/node}" -ge 24 ] || rm -rf "$d"; done \
 && for d in externals/node*; do \
      rm -rf "$d/lib/node_modules/npm" "$d/lib/node_modules/corepack" "$d/bin/npm" "$d/bin/npx" "$d/bin/corepack"; done

# Same base as the official image (its images/Dockerfile, read at 2.338.2), without sudo and without the Docker engine.
FROM mcr.microsoft.com/dotnet/runtime-deps:8.0-noble@sha256:7745316518f2abec3e133889558c2e8d4b616d3ca138db4c5b8c0914a0af3919

ARG DEBIAN_FRONTEND=noninteractive
ENV RUNNER_MANUALLY_TRAP_SIG=1 \
    ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT=1 \
    ImageOS=ubuntu24
# The browser of the checks that launch Chrome (the served repositories read CHROME before channel "chrome").
ENV CHROME=/usr/lib/chromium/chromium

# Job tools, Chromium and Playwright system dependencies: git, jq, curl, python3 (checks), compilation (cargo), gh (release
# workflows), util-linux (setpriv); Chromium for the checks that launch Chrome through CHROME (playwright-core, set above
# and passed to the jobs), measuring text as Chrome does on ubuntu-latest (tests/image-test.sh); the system libraries of
# WebKit and Chromium, whose browsers the job still downloads (`playwright install webkit`, without --with-deps: no sudo at
# runtime); Xvnc (tigervnc-standalone-server: Xtigervnc, linked as Xvnc by update-alternatives), a virtual screen served
# over VNC, for checks that drive a browser behind a noVNC page (start it with -localhost: it listens on every interface). Chromium, not Google Chrome: Google's terms allow no redistribution of Chrome, and this image is public. Ubuntu
# 24.04 ships Chromium as a snap only, so it comes from Linux Mint 22.3 (built on Ubuntu 24.04), whose archive is pinned to
# that one package (apt/linuxmint.pref, asserted after the install) and checked against Mint's signing key (apt/); its
# third-party notices are written to /usr/share/doc/chromium/THIRD_PARTY_NOTICES.html, and its sandbox helper loses its
# setuid bit (no-new-privileges ignores it anyway). Playwright requires Node >= 20, which the Ubuntu archive does not have:
# the newest Node bundled with the official image runs it, mounted, not copied. One heavy apt layer, one index download
# (Playwright refreshes it once more for its own list); additions come last.
# REFRESH (the day, starting at 05:00 UTC; set by the CI) rebuilds this layer and every later one
# each day: the CI reuses unchanged layers from its build cache within a day only, so the packages (apt-get upgrade,
# Chromium) are never older than the build day.
# To rebuild from scratch the same day (urgent package fix), change the text of the `echo` below in that release.
ARG REFRESH=none
# renovate: datasource=npm depName=playwright
ARG PLAYWRIGHT_VERSION=1.66.0
RUN --mount=type=bind,from=upstream,source=/home/runner/externals,target=/tmp/externals \
    --mount=type=bind,source=apt,target=/tmp/apt \
    echo "build of ${REFRESH}" \
 && install -m 0644 -D /tmp/apt/linuxmint.asc /etc/apt/keyrings/linuxmint.asc \
 && install -m 0644 /tmp/apt/linuxmint.sources /etc/apt/sources.list.d/linuxmint.sources \
 && install -m 0644 /tmp/apt/linuxmint.pref /etc/apt/preferences.d/linuxmint.pref \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      git jq curl ca-certificates gnupg lsb-release unzip xz-utils zstd python3 python3-venv pipx build-essential pkg-config \
      gh util-linux chromium fonts-liberation tigervnc-standalone-server \
 && NODE_DIR=$(ls -d /tmp/externals/node* | grep -E '/node[0-9]+$' | sort -V | tail -n 1) \
 && test -x "$NODE_DIR/bin/npx" \
 && PATH="$NODE_DIR/bin:$PATH" npx -y "playwright@${PLAYWRIGHT_VERSION}" install-deps webkit chromium \
 && apt-get upgrade -y \
 && apt list --installed 2>/dev/null | awk -F/ '$2 ~ /(^|,)zena[, ]/ {print $1}' | tr '\n' ' ' | grep -qx 'chromium ' \
 && chmod u-s /usr/lib/chromium/chrome-sandbox \
 && /usr/lib/chromium/chromium --credits > /usr/share/doc/chromium/THIRD_PARTY_NOTICES.html \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && test ! -e /usr/bin/sudo

# Runner user (uid 1001, as in the official image and the compose tmpfs), without sudo.
RUN groupadd --gid 1001 runner && useradd --uid 1001 --gid 1001 --create-home --shell /bin/bash runner

# Read-only Rust. The list follows the rust-toolchain.toml files of the served repositories (1.97.0 + wasm32v1-none):
# a job cannot install another toolchain (read-only RUSTUP_HOME). No Renovate here: a toolchain changes when a served
# repository changes its own. The first one in the list is the default.
# CARGO_HOME (downloaded registry) is in memory at runtime, RUSTUP_HOME stays in the image.
ARG RUST_TOOLCHAINS="1.97.0"
ARG RUST_TARGETS="wasm32v1-none"
ENV RUSTUP_HOME=/opt/rustup
RUN curl -fsSL https://sh.rustup.rs | CARGO_HOME=/opt/cargo sh -s -- -y --no-modify-path --profile minimal --default-toolchain none \
 && for t in ${RUST_TOOLCHAINS}; do CARGO_HOME=/opt/cargo /opt/cargo/bin/rustup toolchain install "$t" --profile minimal --target ${RUST_TARGETS}; done \
 && CARGO_HOME=/opt/cargo /opt/cargo/bin/rustup default "${RUST_TOOLCHAINS%% *}" \
 && chmod -R a+rX /opt/rustup /opt/cargo
ENV PATH=/opt/cargo/bin:${PATH}

# The runner folder, copied at every start to an in-memory /home/runner (entrypoint): nothing survives from one job to the
# next.
COPY --from=runner-files --chown=1001:1001 /home/runner /opt/runner-image

# Additions for the served repositories, grown on demand (one image for all of them): a late, small layer, so that adding
# a package makes the host download only this layer and the next ones. DejaVu fonts and fontconfig's tools: Playwright's
# font list has no Latin monospace font, so CSS `monospace` fell back to WenQuanYi Zen Hei Mono (half-width), and the
# text measured by the rendering checks of served repositories differed from GitHub's runners.
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-dejavu-core fontconfig \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0755 entrypoint.sh job-started.sh /usr/local/bin/

LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Ephemeral, hardened GitHub Actions runner (runner-ci)" \
      org.opencontainers.image.licenses="NOASSERTION"

# Starts as root long enough to read the token, then switches to the runner user (entrypoint).
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
