# Self-hosted GitHub Actions runner: deployment and maintenance

`runner-ci` stack: one runner per served private repository, ephemeral (one job, then it restarts fresh). The jobs it takes no longer consume the account's Actions quota; those left on `ubuntu-latest` still do.

Each GitHub release of the repository attaches two files: `docker-compose.yml`, where both images are pinned by version **and** digest, and `env.example`. No command on the host, nothing to build: the stack is pasted into Dockhand and pulls public images already built, tested and scanned by the CI.

## 0. Prerequisites

- **Docker 28.0 or newer** on the host (Dockhand, environment page: engine version). Below that, the host would stay reachable by the jobs: Docker 27 refuses the stack; Docker 26 and earlier ignore the protection, and the runner, which notices it in its startup check, then refuses to register.
- Room: each runner takes up to 6 GB of memory (work folder included) and 3 cores (`MEMORY_MAX`, `CPU_MAX`). Beyond its memory, a job is killed: it fails, it does not slow the host down.
- Served repository **private**: the runner reads the repository's visibility at every start and refuses to register on a public repository.

## 1. Runner token (github.com, ~3 min)

The runner itself asks GitHub for a one-hour registration token at every start, using a fine-grained personal token, **one per served repository** (its leak only gives administration of that repository; GitHub requires this permission to register a repository runner).

1. Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens -> **Generate new token**.
2. Name `runner-ci <repo>`, expiration 1 year (date noted), **Only select repositories** -> the served repository.
3. Repository permissions -> **Administration: Read and write**. Nothing else (Metadata, read-only, comes by itself).

## 2. Status token, for the fallback to GitHub (~2 min)

Each workflow of the served repository first asks whether the runner is online, and otherwise goes back to GitHub-hosted runners (job `choose`). It needs a second, read-only token: **Generate new token**, name `runner-ci status`, the served repositories, **Administration: Read-only**; then, in each served repository, Settings -> Secrets and variables -> Actions -> secret `RUNNER_STATUS_TOKEN`.

## 3. Stack in Dockhand (~3 min)

1. New stack `runner-ci`, content: the `docker-compose.yml` of the [latest release](https://github.com/bowler-hats/runner-ci/releases/latest).
2. Variables (`.env`): `REPO_1=` the served repository (`owner/repo`), `PAT_1=` the token from step 1, to be marked as a secret. The other lines of `env.example` are the recommended values, to be copied only to change them.
3. Deploy: Dockhand pulls both images (~2 GB for the runner).

## 4. Verification (~1 min)

- Log of the `repo-1` service: `Network: direct egress closed, local network refused and public Internet accepted by the proxy`, then `Connected to GitHub` and `Listening for Jobs`. On a mismatch (`MISMATCH network: ...`, public repository, token refused), the runner stops without registering, Docker restarts it in a loop, the workflows stay on GitHub, and the message says what to fix.
- Served repository -> Settings -> Actions -> Runners: `docker-<repo>-...` **Idle**.

## 5. Switch (~1 min)

Served repository -> Settings -> Secrets and variables -> Actions -> Variables -> `RUNNER_DOCKER` = `yes`. Without it, its workflows stay entirely on GitHub. Rollback: delete it (everything goes back to GitHub without touching the workflows), then stop the stack.

## 6. Second served repository

`REPO_2`, `PAT_2` (its token, step 1) and `COMPOSE_PROFILES=second` in the `.env`, then redeploy. Beyond two repositories: one more service and one more network in this repository's compose, through a pull request. In the served repository's workflows: job `choose` and a computed `runs-on` on the heavy jobs, secret `RUNNER_STATUS_TOKEN` (step 2), then `RUNNER_DOCKER` (step 5).

A tool missing from the image (another Rust toolchain, another browser) is added to `images/runner/Dockerfile` through a pull request: at runtime, the runner has no right to install anything. Jobs that build Docker images stay on GitHub: the runner has no access to the host's Docker.

## 7. Maintenance

- **New version** (runner, base images, fixes): Renovate proposes the bump, it is reviewed then merged with a repository version; the CI publishes the images and the GitHub release. Then paste the `docker-compose.yml` of that version into Dockhand again and redeploy: the digest changes, Dockhand pulls the new image. A redeployment without a new compose changes nothing.
- **The runner updates itself** at every start when GitHub publishes a version (default behavior, kept: a runner that is too old no longer receives jobs after 63 days).
- **Tokens**: renew before expiration. An expired token shows as the runner missing from the list and a container restarting in a loop (fallback to GitHub in the meantime).
- **Signs to review**: a job that fails only on the runner (missing tool, memory, site outside ports 80 and 443), an Actions bill that goes back up (runner offline, permanent fallback), a Trivy finding in the Security tab.

## What the stack guarantees, and what it does not

| Guaranteed (tests replayed by the CI on every pull request and before every publication: `tests/network-test.sh`, `tests/token-test.sh`) | Not guaranteed |
|---|---|
| A job reaches neither the local network, nor the host, nor other containers (including the jobs of another repository: one network per repository), even when ignoring the proxy (internal IPv4-only network, Docker 28 isolated mode). Beyond one runner per repository (`RUNNERS_1`), the runners of the same repository can reach each other | A container's isolation is not that of a virtual machine: a kernel flaw remains a risk; keep the kernel and Docker up to date |
| Through the proxy, public Internet over HTTP(S) only; every private address refused, even behind a public name | A service the router exposes on the Internet, and the router itself through its public address, stay reachable as from the Internet |
| The code of the jobs does not read the runner token (fresh environment under the `runner` user) | A job's code sees that job's GitHub token and the secrets the workflow passes it, as on GitHub |
| Nothing from a job survives into the next: work folder in memory, read-only filesystem, container restarted | A job sent to the runner when it goes down right after the choice waits in the queue (up to 24 h): rerun it |
| The image pulled is the one the CI built, tested and scanned (digest of the release compose) | The code of the repository, its CI and the actions it calls is trusted: whoever takes control of it makes its code run on the host. Mitigations: review of every bump, actions pinned by digest, no automatic merge |
