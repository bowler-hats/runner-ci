# Self-hosted GitHub Actions runner: deployment and maintenance

`runner-ci` stack: runners for the private repositories of one organization, or of one repository at a time on a personal account, ephemeral (one job, then they restart fresh). The jobs it takes no longer consume the account's Actions quota; those left on `ubuntu-latest` still do.

<!-- BEGIN GENERATED: version -->
This guide describes the stack of the [latest release](https://github.com/bowler-hats/runner-ci/releases/latest): images `ghcr.io/bowler-hats/runner-ci` and `ghcr.io/bowler-hats/runner-ci-egress`, pinned by version and digest in the compose attached to each release and on the `deploy` branch (the sources tag them `unreleased`).
<!-- END GENERATED: version -->

![Architecture: private repositories on GitHub, runner-ci stack on a Docker host, egress proxy, local network closed](docs/architecture.svg)

Each GitHub release of the repository attaches two files: `docker-compose.yml`, where both images are pinned by version **and** digest, and `env.example`. The CI then writes on the `deploy` branch, which the Dockhand stack follows, that compose and a `.env` made from `env.example` with every recommended value active and no secret (`PAT_1` empty); Dockhand reads that `.env` next to the compose without any setting. No command on the host, nothing to build, nothing to paste: Dockhand pulls public images already built, tested and scanned by the CI. Sources keep the template `.env.example` only, never a `.env`: secrets stay in Dockhand.

## What the images contain

Both images are built by this repository's CI from `images/`; the runner has no right to install anything at runtime, so every tool a job needs is in the image.

<!-- BEGIN GENERATED: images -->
| Image | Part | Content |
|---|---|---|
| `runner-ci` | Base image | `mcr.microsoft.com/dotnet/runtime-deps:8.0-noble` |
| `runner-ci` | Job tools, Chromium and Playwright system dependencies | `git`, `jq`, `curl`, `ca-certificates`, `gnupg`, `lsb-release`, `unzip`, `xz-utils`, `zstd`, `python3`, `python3-venv`, `pipx`, `build-essential`, `pkg-config`, `gh`, `util-linux`, `chromium`, `fonts-liberation`; `playwright@1.65.2` system dependencies of webkit, chromium |
| `runner-ci` | Read-only Rust | toolchains `1.97.0`, targets `wasm32v1-none` |
| `runner-ci` | Additions for the served repositories, grown on demand (one image for all of them) | `fonts-dejavu-core`, `fontconfig` |
| `runner-ci` | Copied from `ghcr.io/actions/actions-runner:2.338.2` | `/home/runner` to `/opt/runner-image` |
| `runner-ci` | Copied file | `entrypoint.sh job-started.sh` to `/usr/local/bin/` |
| `runner-ci-egress` | Base image | `ubuntu/squid:7.2-26.04_stable` |
| `runner-ci-egress` | Copied file | `squid.conf` to `/etc/squid/egress.conf` |
<!-- END GENERATED: images -->

The browser is **Chromium, not Google Chrome**: Google's terms allow no redistribution of Chrome, and these images are public. Ubuntu 24.04 ships Chromium as a snap only, so it comes from the archive of Linux Mint 22.3 (built on Ubuntu 24.04), checked against Mint's signing key and pinned to that one package (the build fails if anything else comes from it); its third-party notices are in `/usr/share/doc/chromium/THIRD_PARTY_NOTICES.html`. The image sets `CHROME` to its binary and passes it to the jobs: checks that launch Chrome through `CHROME` use it, and the CI checks that it measures text as Chrome does on `ubuntu-latest`. A job that launches Playwright's `channel: "chrome"` without reading `CHROME` finds no browser.

The runner also keeps the Node versions bundled with the official runner image that are 24 or newer (today Node 24 alone), as bare binaries (no npm, npx or corepack): every JavaScript action runs on them, including those that declare `node20` or older, as on GitHub's runners since Node 20 was removed (2026-09-23). A job that needs npm installs its own Node. The runners have no swap (`memswap_limit` equal to `MEMORY_MAX`) and their logs, like the proxy's, rotate (Docker's `local` driver, about 100 MB per container; it replaces the host's default log driver for this stack only).

## 0. Prerequisites

- **Docker 28.0 or newer** on the host (Dockhand, environment page: engine version). Below that, the host would stay reachable by the jobs: Docker 27 refuses the stack; Docker 26 and earlier ignore the protection, and the runner, which notices it in its startup check, then refuses to register.
- Room: each runner takes up to `MEMORY_MAX` of memory (work folder included) and `CPU_MAX` cores; defaults in the table of step 3. Beyond its memory, a job is killed: it fails, it does not slow the host down.
- **Dockhand 1.0.60 or newer** (Git stacks with variables kept in Dockhand, secrets included).
- Served repositories **private**: at every start, the runner reads the repository's visibility (repository mode) or the runner group's setting (organization mode) and refuses to register if public repositories could send it jobs; before every job, its job-started hook refuses a public repository and a pull request from a fork.

## 1. Runner token (github.com, ~3 min)

At every start, the runner asks GitHub for a just-in-time configuration (valid for that runner and one job) with a fine-grained personal token. Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens -> **Generate new token**, name `runner-ci`, expiration 366 days at most, the cap an organization sets by default (date noted), then:

- **Organization** (one runner set for all its private repositories): **Resource owner** -> the organization; **Repository access** -> **Public repositories** (the narrowest choice: the token sees no private repository, and the organization permission is enough); Organization permissions -> **Self-hosted runners: Read and write**. A template link fills in everything but the repository access: `https://github.com/settings/personal-access-tokens/new?name=runner-ci&target_name=<organization>&expires_in=366&organization_self_hosted_runners=write` ([URL parameters](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens), read 2026-12-05). If the organization requires approval, an owner approves the request (organization Settings -> Personal access tokens -> Pending requests); a token created by an owner is approved at once and never shows there. One token in all, whatever the number of repositories. Created by an organization owner, it can register a runner of its own that would receive the jobs, and their secrets, of every private repository of the organization: keep it only in the stack's secret variables, with an expiration. The organization's runner group (`Default` unless `RUNNER_GROUP` says otherwise) must not allow public repositories, which is GitHub's default: the runner checks it.
- **Repository** (personal account, where a runner registers on a single repository): **Only select repositories** -> the served repository; Repository permissions -> **Administration: Read and write** (GitHub requires it to register a repository runner). One token per served repository: its leak only gives administration of that repository. A repository of an organization that limits repository-level runners (organization Settings -> Actions -> General -> Runners) must be on that list, otherwise GitHub refuses the registration; the organization mode is not concerned (its runner group decides).

Nothing else: Metadata, read-only, comes by itself.

## 2. Status token, for the fallback to GitHub (~2 min)

Each workflow of a served repository first asks whether the runner is online, and otherwise goes back to GitHub-hosted runners (job `choose`, step 5; on `ubuntu-slim`: about ten seconds, billed one minute at the lowest rate). It needs a second, read-only token, the same for every served repository: **Generate new token**, name `runner-ci status`, then Repository access -> **Public repositories** and Organization permissions -> **Self-hosted runners: Read-only** (organization; it lists the organization's runners; template link: `https://github.com/settings/personal-access-tokens/new?name=runner-ci+status&target_name=<organization>&expires_in=366&organization_self_hosted_runners=read`), or the served repositories with **Administration: Read-only** (repository mode). Then store it as the secret `RUNNER_STATUS_TOKEN`: once, as an organization secret (organization Settings -> Secrets and variables -> Actions, access: private repositories) on GitHub Team or above; in each served repository (its Settings -> Secrets and variables -> Actions) on a personal account or an organization on GitHub Free, whose private repositories do not see organization secrets ([Using secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets), read 2026-12-04). A repository secret of the same name takes precedence over the organization secret: when moving to the organization level, delete the per-repository copies, otherwise renewing the organization secret does not reach those repositories ([Secrets reference](https://docs.github.com/en/actions/reference/security/secrets), read 2026-12-04).

## 3. Stack in Dockhand (~5 min)

Dockhand follows the browser's language; French labels in brackets.

1. Settings (Paramètres) -> Git -> Repositories (Dépôts) -> Add repository (Ajouter un dépôt): Name `runner-ci`, Repository URL `https://github.com/bowler-hats/runner-ci.git`, Branch `deploy`, Credential None (public repository). Test, then Add repository.
2. Stacks -> From Git (Depuis Git): Repository `runner-ci`, Stack name `runner-ci`, Branch **`deploy`**, Compose file path `docker-compose.yml`, Additional env file empty (the `.env` of the branch is read by itself), Enable scheduled sync (Activer la synchronisation planifiée) on, Custom, `*/5 * * * *` (every 5 minutes: a read of a public Git branch, at no cost; Dockhand's cron editor accepts a step on `*` but refuses one on a range such as `7-59/15`). Build images on deploy, Re-pull images, Force redeployment and the webhook stay off: the images are built and pinned by digest, and GitHub cannot reach the host.
3. Environment variables, in the right panel: **Populate** (Remplir) lists the variables of the branch's `.env` at their recommended values. Set `ORG_1=` the organization, or `REPO_1=` the served repository (`owner/repo`), and `PAT_1=` the token from step 1, marked as a secret (key icon, Mark as secret); `ALLOWED_ACTORS=` the logins allowed to start jobs on the runner (yours and your bots', comma-separated) is recommended. Leave the other values as they are: Dockhand stores only the values that differ from the file (and the secrets), so the others follow each release. Never set `IMAGE_RUNNER` nor `IMAGE_EGRESS`, which would replace the pinned images (see the rollback, section 7). A secret reaches the compose through the shell environment, which takes precedence over the `.env` ([interpolation](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/), read 2026-12-05).
4. Turn Deploy now (Déployer maintenant) on, then **Deploy** (Déployer): Dockhand pulls both images.

### Settings of the `.env`

Variables of the Dockhand stack. `PAT_1` and one of `ORG_1` or `REPO_1` are required; every other variable of the branch's `.env` is at its recommended value, changed only to depart from it.

<!-- BEGIN GENERATED: variables -->
| Variable | Default | Description |
|---|---|---|
| `PAT_1` | **required** | Fine-grained token of `ORG_1` or `REPO_1` (step 1), to be marked as a secret in Dockhand. |
| `REPO_1` | empty | Private repository served by the first service, as `owner/repo` (repository mode, step 3). |
| `ORG_1` | empty | Organization served by the first service (organization mode, step 1); exactly one of `ORG_1` or `REPO_1`. |
| `PAT_2` | empty | Fine-grained token of `ORG_2` or `REPO_2`. |
| `REPO_2` | empty | Private repository served by the second service (profile `second`, section 6). |
| `ORG_2` | empty | Organization served by the second service; exactly one of `ORG_2` or `REPO_2` with the profile `second`. |
| `COMPOSE_PROFILES` | empty | `second` turns the second service on. |
| `IMAGE_RUNNER` | `ghcr.io/bowler-hats/runner-ci:<version>@<digest>` | Runner image, pinned by version and digest in the compose of the `deploy` branch; set only to roll back (section 7). |
| `IMAGE_EGRESS` | `ghcr.io/bowler-hats/runner-ci-egress:<version>@<digest>` | Proxy image, pinned likewise; set only to roll back. |
| `RUNNER_PREFIX` | `docker` | Start of the runner names, `<prefix>-<organization or repo>-<container>-<random>`; the label stays `docker`. |
| `RUNNER_GROUP` | `Default` | Organization mode: runner group the runners join; it must not allow public repositories (checked at every start). |
| `JOB_TIMEOUT_MINUTES` | `360` | Longest job, in minutes: beyond it, the runner and the job are stopped (GitHub allows 5 days on a self-hosted runner). |
| `ALLOWED_ACTORS` | empty | Comma-separated logins allowed to start jobs on the runner (for example yours and `renovate[bot]`); empty: any actor of the served repositories. |
| `RUNNERS_1` | `1` | Number of runners of the first service (organization or repository); above 1, they can reach each other. |
| `RUNNERS_2` | `1` | Number of runners of the second service. |
| `MEMORY_MAX` | `7g` | Memory limit of each runner, its in-memory folders and shared memory included. |
| `CPU_MAX` | `3` | CPU cores of each runner. |
| `PIDS_MAX` | `2048` | Process limit of each runner (a browser and a Rust build run in parallel). |
| `WORK_SIZE` | `4g` | In-memory work folder `/home/runner`: runner copy, checked-out repository, builds. |
| `TMP_SIZE` | `1g` | In-memory `/tmp`. |
<!-- END GENERATED: variables -->

## 4. Verification (~1 min)

- Log of the `repo-1` service (container `runner-ci-repo-1-1`, then `-2`… with `RUNNERS_1` above 1): search it for these fixed parts of lines, which come in this order among others: `startup check` (the line reads `Network: direct egress closed, local network refused and public Internet accepted by the proxy (startup check)`), `just-in-time configuration received` (the line starts with the runner's name, which changes at every start), then `Connected to GitHub` and `Listening for Jobs`. On a mismatch (`MISMATCH network: ...`, public repository, token refused), the runner stops without registering, Docker restarts it in a loop, the workflows stay on GitHub, and the message says what to fix.
- Organization (or served repository) -> Settings -> Actions -> Runners: `docker-<organization or repo>-...` **Idle**.

## 5. Job routing (nothing to do)

![Routing: the choose job sends the heavy jobs to the runner when it is online or when choose fails, otherwise to GitHub](docs/job-routing.svg)

Nothing to switch on: the `choose` job of a served repository runs unless the variable `RUNNER_DOCKER` is `no` (case ignored). The heavy jobs read its answer: `runs-on: ${{ fromJSON(needs.choose.result == 'success' && needs.choose.outputs.runner || needs.choose.result == 'skipped' && '"ubuntu-latest"' || '["self-hosted","docker"]') }}`. If `choose` itself fails (for example, the Actions budget is used up and GitHub does not start hosted jobs, or hosted runners are down), they go to the self-hosted runner instead of GitHub, so an empty budget does not stop the checks; a job that gathers the others into a required check follows the same rule, on `ubuntu-slim` otherwise. With no runner online at that moment, such a job waits in the queue (up to 24 hours). An unreadable runner list (missing, expired or refused token, GitHub API down) does not fail `choose`: it answers GitHub, with a warning. Light jobs (a comparison, `gh` calls) belong on `ubuntu-slim`, the lowest rate. Rollback: `RUNNER_DOCKER` = `no`, on GitHub Team or above as an organization variable (organization Settings -> Secrets and variables -> Actions -> Variables; Repository access: all repositories, or Selected repositories for only some), on a personal account or an organization on GitHub Free as a variable of each served repository (Settings -> Secrets and variables -> Actions -> Variables) ([Store information in variables](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables), read 2026-12-04); everything goes back to GitHub without touching the workflows; once no repository uses the runner, stop the stack. A repository variable of the same name overrides the organization variable ([Variables reference](https://docs.github.com/en/actions/reference/workflows-and-actions/variables), read 2026-12-04): delete any repository `RUNNER_DOCKER` left from an earlier setup, otherwise a `no` set on the organization does not reach that repository; an organization variable `yes` left from an earlier setup can be deleted.

## 6. Another served repository

In organization mode, nothing changes on the stack: every private repository of the organization can send jobs to its runners. On a personal account, a second repository takes the second service: `REPO_2`, `PAT_2` (its token, step 1, as a secret) and `COMPOSE_PROFILES=second` in the stack's variables, then redeploy; beyond two, one more service and one more network in this repository's compose, through a pull request. In either case, in the served repository: job `choose` and a computed `runs-on` on the heavy jobs, the secret `RUNNER_STATUS_TOKEN` (step 2: already available through an organization secret open to private repositories, otherwise create it); no variable (step 5). More runners for parallel jobs: `RUNNERS_1`.

A tool missing from the image (another Rust toolchain, another browser) is added to `images/runner/Dockerfile` through a pull request: at runtime, the runner has no right to install anything. Jobs that build Docker images stay on GitHub: the runner has no access to the host's Docker.

## 7. Maintenance

- **New version** (runner, base images, fixes): Renovate proposes the bump, it is reviewed then merged with a repository version; the CI publishes the images and the GitHub release, then moves the `deploy` branch. Within 5 minutes, Dockhand sees the new compose, pulls the new images and recreates the containers: nothing to do. The merge is the only approval. A job running at that moment is cut off: rerun it.
- **Rollback**: in the stack's variables, `IMAGE_RUNNER` and `IMAGE_EGRESS` set to the pinned images of the previous release (its `docker-compose.yml`), then redeploy; to follow the `deploy` branch again, delete them and redeploy (until then, the stack keeps the rollback images). Organization mode starts with 1.3.0: no earlier release serves an organization, so roll back no further than 1.3.0, or switch the repositories back to GitHub (section 5) and wait for a fix.
- **Runner version**: a just-in-time runner never updates itself, so the runner version follows the image: merge Renovate's runner bump with a release of this stack. GitHub stops sending jobs to a runner version 63 days after a newer one becomes available, and at once after a critical security release ([self-hosted runners reference](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#runner-software-updates-on-self-hosted-runners), read 2026-12-04). At every start the runner reads that date for its version from GitHub (`runtime_deprecates_at`): it prints it as a `WARNING` once one is set, and past it, it does not register, an idle runner stops within 5 minutes (the served repositories fall back to GitHub), and it retries every hour.
- **Tokens**: renew before expiration. An expired token shows as the runner missing from the list and a container restarting in a loop (fallback to GitHub in the meantime).
- **Signs to review**: a job that fails only on the runner (missing tool, memory, site outside ports 80 and 443, a job refused by the job-started hook: its log says why, longer than `JOB_TIMEOUT_MINUTES`), a `WARNING runner … receives jobs until` line in the runner's log (runner bump to merge before that date), an Actions bill that goes back up (runner offline, permanent fallback), a Trivy finding in the Security tab.

## What the stack guarantees, and what it does not

Egress rules of the proxy (`images/egress/squid.conf`):

<!-- BEGIN GENERATED: egress -->
- Ports allowed: `80`, `443`, and only `443` through a tunnel (`CONNECT`); any other port is refused.
- Destinations refused, checked on the address the proxy resolves itself: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/3`, `::/128`, `::1/128`, `64:ff9b::/96`, `fc00::/7`, `fe80::/10`, `ff00::/8`, and the proxy's own addresses.
- Everything else, that is the public Internet, is allowed.
<!-- END GENERATED: egress -->

| Guaranteed (tests replayed by the CI on every pull request and before every publication: `tests/network-test.sh`, `tests/token-test.sh`) | Not guaranteed |
|---|---|
| A job reaches neither the local network, nor the host, nor other containers (including the jobs of the other service: one network per service), even when ignoring the proxy (internal IPv4-only network, Docker 28 isolated mode). Beyond one runner per service (`RUNNERS_1`), the runners of the same service can reach each other | A container's isolation is not that of a virtual machine: a kernel flaw remains a risk; keep the kernel and Docker up to date |
| Through the proxy, public Internet over HTTP(S) only; every private address refused, even behind a public name | A service the router exposes on the Internet, and the router itself through its public address, stay reachable as from the Internet |
| The code of the jobs does not read the runner token (fresh environment under the `runner` user) | A job's code sees that job's GitHub token and the secrets the workflow passes it, as on GitHub |
| Nothing from a job survives into the next: work folder in memory, read-only filesystem, container restarted, just-in-time runner valid for one job | A job sent to the runner when it goes down right after the choice waits in the queue (up to 24 h): rerun it |
| Before every job, the job-started hook of the image refuses a public repository, a pull request or a run coming from another repository (a fork), and any actor outside `ALLOWED_ACTORS` when it is set; the workflow cannot change it. A runner whose registration GitHub dropped before any job is stopped and restarted fresh | In organization mode, the runners of one service serve every private repository of the organization: above one runner (`RUNNERS_1`), jobs of different repositories can reach each other. A workflow started by a comment on a fork's pull request runs the default branch's code and passes the hook (unless `ALLOWED_ACTORS` filters the commenter): it must not check out the fork's code |
| A job that runs longer than `JOB_TIMEOUT_MINUTES` (6 h by default) is stopped with its runner | Within that time, a job uses the runner's processor and memory as it likes, up to `CPU_MAX` and `MEMORY_MAX` |
| The image pulled is the one the CI built, tested and scanned (digest of the release compose) | The code of the repository, its CI and the actions it calls is trusted: whoever takes control of it makes its code run on the host, within 5 minutes, through the `deploy` branch. Mitigations: review of every bump, actions pinned by digest, no automatic merge, and the CI jobs that hold publishing rights run no file of the repository (they push what jobs without any right built and tested) |
