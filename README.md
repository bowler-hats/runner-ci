# runner-ci

Self-hosted, ephemeral, hardened GitHub Actions runner for **private** repositories: a Docker Compose stack (runner + egress proxy) that Dockhand follows from the `deploy` branch, with nothing to build, paste or install on the host. A second, independent stack, the **clock**, starts the scheduled workflows that GitHub's scheduler drops.

- **Images**: `ghcr.io/bowler-hats/runner-ci` (official runner + Chromium, Playwright dependencies, Rust), `ghcr.io/bowler-hats/runner-ci-egress` (squid: public Internet only) and `ghcr.io/bowler-hats/runner-ci-clock` (Node, no dependency), published by this repository's CI with SBOM, provenance and GitHub attestation.
- **Compose**: attached to each [release](https://github.com/bowler-hats/runner-ci/releases), images pinned by version and digest; the runners' stack at the root, the clock's in `clock/` (`clock-docker-compose.yml` in the release).
- **Clock**: one GitHub App of the organization (created in two clicks from the clock's page, no personal token) and a container that, every minute, launches by `workflow_dispatch` the scheduled workflow runs GitHub did not create, in every repository the App can see; optional [Healthchecks.io](https://healthchecks.io) monitoring (GUIDE.md, section 8).
- **Scope**: the private repositories of one organization (one token, one runner set), or one repository per service on a personal account; just-in-time runners, one job each.
- **Isolation**: one internal network per service, with no route and no access to the host (Docker >= 28); egress through the proxy, which refuses every private address; the runner token is out of reach of the jobs; the runner refuses to register where public repositories could reach it, and a hook in the image refuses forks, public repositories and, if listed, unknown actors before every job; jobs are capped in duration.
- **Deployment and maintenance**: [GUIDE.md](GUIDE.md), also as a [web page](https://bowler-hats.github.io/runner-ci/). History: [CHANGELOG.md](CHANGELOG.md).

This repository never registers a runner on itself: its CI runs on GitHub-hosted runners.
