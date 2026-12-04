# runner-ci

Self-hosted, ephemeral, hardened GitHub Actions runner for **private** repositories: a Docker Compose stack (runner + egress proxy) to paste into Dockhand, with nothing to build or install on the host.

- **Images**: `ghcr.io/bowler-hats/runner-ci` (official runner + Chrome, Playwright dependencies, Rust) and `ghcr.io/bowler-hats/runner-ci-egress` (squid: public Internet only), published by this repository's CI with SBOM, provenance and GitHub attestation.
- **Compose**: attached to each [release](https://github.com/bowler-hats/runner-ci/releases), images pinned by version and digest.
- **Isolation**: one internal network per served repository, with no route and no access to the host (Docker >= 28); egress through the proxy, which refuses every private address; the runner token is out of reach of the jobs; the runner refuses to register on a public repository.
- **Deployment and maintenance**: [GUIDE.md](GUIDE.md), also as a [web page](https://bowler-hats.github.io/runner-ci/). History: [CHANGELOG.md](CHANGELOG.md).

This repository never registers a runner on itself: its CI runs on GitHub-hosted runners.
