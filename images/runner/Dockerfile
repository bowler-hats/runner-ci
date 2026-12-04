# Image of the self-hosted GitHub Actions runner: official runner image + job tools, installed here once and for all; at
# runtime, the container has neither useful sudo nor the right to install (no-new-privileges).
# Base: version and digest bumped together by Renovate (dockerfile manager); Ubuntu 24.04 (the runner's images/Dockerfile,
# read on 2026-11-30).
FROM ghcr.io/actions/actions-runner:2.338.2@sha256:6d0b2d80d80f143f77dcb676e50920100bbb547e39e883454d57f45ab8c31300

USER root
ARG DEBIAN_FRONTEND=noninteractive

# Basic job tools: git, jq, curl, python3 (checks), compilation (cargo), gh (release workflows), util-linux (setpriv).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git jq curl ca-certificates gnupg unzip xz-utils zstd python3 python3-venv pipx build-essential pkg-config gh util-linux \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/*

# Google Chrome stable: verifiers that launch "channel: chrome" (playwright-core), as on ubuntu-latest.
RUN curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
      > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

# Playwright system dependencies for WebKit and Chromium. The browsers themselves are still downloaded by the job
# (`playwright install webkit`, without --with-deps: no sudo at runtime).
# Node: the most recent of those the runner bundles, because Playwright requires Node >= 20 and the image's Ubuntu 24.04 only has
# 18.19. The runner archive (read at 2.338.2) contains node20, node24 (with npm) and node20_alpine, node24_alpine (musl, no
# npm): only the nodeNN folders are kept, and a missing npx stops the build.
# renovate: datasource=npm depName=playwright
ARG PLAYWRIGHT_VERSION=1.65.1
RUN NODE_DIR=$(ls -d /home/runner/externals/node* | grep -E '/node[0-9]+$' | sort -V | tail -n 1) \
 && test -x "$NODE_DIR/bin/npx" \
 && apt-get update \
 && PATH="$NODE_DIR/bin:$PATH" npx -y "playwright@${PLAYWRIGHT_VERSION}" install-deps webkit chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && for d in /home/runner/externals/node*; do [ "$d" = "$NODE_DIR" ] && continue; \
      rm -rf "$d/lib/node_modules/npm" "$d/lib/node_modules/corepack" "$d/bin/npm" "$d/bin/npx" "$d/bin/corepack"; done
# The older bundled Node keeps only its binary (it runs the actions that ask for it): its npm, which the runner never calls,
# carries packages with critical fixed vulnerabilities (Trivy gate, tools/trivy.sh).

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

# The runner is copied from the image to an in-memory folder at every start (entrypoint): nothing survives from one job to the next.
RUN cp -a /home/runner /opt/runner-image
COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh

LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Ephemeral, hardened GitHub Actions runner (runner-ci)" \
      org.opencontainers.image.licenses="NOASSERTION"

# Starts as root long enough to read the token, then switches to the runner user (entrypoint).
USER root
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
