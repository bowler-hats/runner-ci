# runner-ci

Self-hosted, ephemeral, hardened GitHub Actions runner for **private** repositories: a Docker Compose stack (runner + egress proxy) that Dockhand follows from the `deploy` branch, with nothing to build, paste or install on the host.

- **Images**: `ghcr.io/bowler-hats/runner-ci` (official runner + Chromium, Playwright dependencies, Rust) and `ghcr.io/bowler-hats/runner-ci-egress` (squid: public Internet only), published by this repository's CI with SBOM, provenance and GitHub attestation.
- **Compose**: attached to each [release](https://github.com/bowler-hats/runner-ci/releases), images pinned by version and digest.
- **Scope**: the private repositories of one organization (one token, one runner set), or one repository per service on a personal account; just-in-time runners, one job each.
- **Isolation**: one internal network per service, with no route and no access to the host (Docker >= 28); egress through the proxy, which refuses every private address; the runner token is out of reach of the jobs; the runner refuses to register where public repositories could reach it, and a hook in the image refuses forks, public repositories and, if listed, unknown actors before every job; jobs are capped in duration.
- **Deployment and maintenance**: [GUIDE.md](GUIDE.md), also as a [web page](https://bowler-hats.github.io/runner-ci/). History: [CHANGELOG.md](CHANGELOG.md).

This repository never registers a runner on itself: its CI runs on GitHub-hosted runners.
