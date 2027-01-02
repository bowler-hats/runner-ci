# Self-hosted GitHub Actions runner: deployment and maintenance

The `runner-ci` stack runs GitHub Actions jobs on your own Docker host. It serves the private repositories of one organization or, on a personal account, one repository at a time. Each runner is ephemeral: one job, then it restarts fresh.

The jobs it takes no longer consume the account's Actions quota; those left on `ubuntu-latest` still do.

Three optional stacks go with it, each independent:

- the **clock** (section 8) starts the scheduled workflows that GitHub's own scheduler drops; its stack also holds the **panel** (section 11), a live board;
- the **backup** (section 9) copies every repository each night;
- the **builder** (section 10) takes the jobs that need Docker, each in a virtual machine of its own.

<!-- BEGIN GENERATED: version -->
This guide describes the stacks of the [latest release](https://github.com/bowler-hats/runner-ci/releases/latest): images `ghcr.io/bowler-hats/runner-ci-egress` and `ghcr.io/bowler-hats/runner-ci` for the runners, `ghcr.io/bowler-hats/runner-ci-clock` for the clock (section "Clock"), `ghcr.io/bowler-hats/runner-ci-backup` for the backup (section "Backup") and `ghcr.io/bowler-hats/runner-ci-builder`, with the runners' proxy, for the builder (section "Builder"), pinned by version and digest in the composes attached to each release and on the `deploy` branch (the sources tag them `unreleased`).
<!-- END GENERATED: version -->

![Architecture: private repositories on GitHub, runner-ci stack on a Docker host, egress proxy, local network closed](docs/architecture.svg)

No command on the host, nothing to build, nothing to paste: Dockhand follows the `deploy` branch and pulls public images already built, tested and scanned by the CI.

| Stack | On the `deploy` branch | Attached to each release |
|---|---|---|
| Runners | root | `docker-compose.yml`, `env.example` |
| Clock | `clock/` | `clock-docker-compose.yml`, `clock-env.example` |
| Backup | `backup/` | `backup-docker-compose.yml`, `backup-env.example` |
| Builder | `builder/` | `builder-docker-compose.yml`, `builder-env.example` |

On the branch, each folder holds a `docker-compose.yml`, its images pinned by version **and** digest, and a `.env.example` with every recommended value active and no secret (`PAT_1` empty). Each stack names that `.env.example` as its Additional env file in Dockhand.

Secrets stay in Dockhand. Never use a file named `.env`, which reads as a leaked secret: the sources hold none.

## What the images contain

The runner has no right to install anything at runtime, so every tool a job needs is in its image. This repository's CI builds all five images from `images/`.

<!-- BEGIN GENERATED: images -->
| Image | Part | Content |
|---|---|---|
| `runner-ci` | Base image | `mcr.microsoft.com/dotnet/runtime-deps:8.0-noble` |
| `runner-ci` | Job tools, Chromium and Playwright system dependencies | `git`, `jq`, `curl`, `ca-certificates`, `gnupg`, `lsb-release`, `unzip`, `xz-utils`, `zstd`, `python3`, `python3-venv`, `pipx`, `build-essential`, `pkg-config`, `gh`, `util-linux`, `chromium`, `fonts-liberation`, `tigervnc-standalone-server`; `playwright@1.66.1` system dependencies of webkit, chromium |
| `runner-ci` | Read-only Rust | toolchains `1.97.0`, targets `wasm32v1-none` |
| `runner-ci` | Additions for the served repositories, grown on demand (one image for all of them) | `fonts-dejavu-core`, `fontconfig` |
| `runner-ci` | Copied from `ghcr.io/actions/actions-runner:2.339.1` | `/home/runner` to `/opt/runner-image` |
| `runner-ci` | Copied file | `entrypoint.sh job-started.sh` to `/usr/local/bin/` |
| `runner-ci-egress` | Base image | `ubuntu/squid:7.2-26.04_stable` |
| `runner-ci-egress` | Copied file | `squid.conf` to `/etc/squid/egress.conf` |
| `runner-ci-egress` | Copied file | `egress.pl` to `/usr/local/lib/egress.pl` |
| `runner-ci-clock` | Base image | `node:26.15.1-alpine3.25` |
| `runner-ci-clock` | Copied file | `*.mjs` to `/app/` |
| `runner-ci-clock` | Copied file | `panel/` to `/app/panel/` |
| `runner-ci-backup` | Base image | `node:26.15.1-alpine3.25` |
| `runner-ci-backup` | Tools | `git`, `git-lfs`, `openssl`, `python3` |
| `runner-ci-backup` | Installed | Python packages `github-backup 0.69.2` (pip, hashes required) |
| `runner-ci-backup` | restic | `restic 0.20.0` (release binary, checked against the release SHA256SUMS) |
| `runner-ci-backup` | Copied file | `backup/requirements.txt` to `/tmp/requirements.txt` |
| `runner-ci-backup` | Copied file | `clock/github.mjs clock/redact.mjs clock/healthchecks.mjs clock/app.mjs clock/server.mjs` to `/app/clock/` |
| `runner-ci-backup` | Copied file | `backup/*.mjs` to `/app/backup/` |
| `runner-ci-backup` | Copied file | `backup/git-shim.sh` to `/app/backup/bin/git` |
| `runner-ci-builder` | Base image | `ubuntu:26.04` |
| `runner-ci-builder` | Virtual machine and its relay to the proxy | `qemu-system-x86`, `qemu-utils`, `socat`, `jq`, `curl`, `ca-certificates`, `util-linux` |
| `runner-ci-builder` | Copied from `ubuntu:26.04` | `/out/` to `/opt/vm/` |
| `runner-ci-builder` | Copied from `ghcr.io/actions/actions-runner:2.339.1` | `/files/version` to `/opt/vm/runner-version` |
| `runner-ci-builder` | Copied file | `runner/entrypoint.sh builder/vm.sh` to `/usr/local/bin/` |
| `runner-ci-builder`, virtual machine | Base image | `ubuntu:26.04` |
| `runner-ci-builder`, virtual machine | Kernel, init, Docker, transparent way out (redsocks), libraries of the runner and of Node (libatomic1, since Node 26), job tools | `linux-image-virtual`, `systemd-sysv`, `udev`, `kmod`, `iproute2`, `iptables`, `redsocks`, `sudo`, `util-linux`, `docker.io`, `docker-buildx`, `docker-compose-v2`, `libicu78`, `libssl3t64`, `libkrb5-3`, `zlib1g`, `libstdc++6`, `libatomic1`, `git`, `jq`, `curl`, `wget`, `ca-certificates`, `gnupg`, `openssl`, `unzip`, `zip`, `xz-utils`, `zstd`, `file`, `procps`, `python3`, `python3-pip`, `python3-venv`, `gh`, `skopeo` |
| `runner-ci-builder`, virtual machine | Copied from `node:26.15.1-trixie-slim` | `/usr/local/bin/node` to `/usr/local/bin/node` |
| `runner-ci-builder`, virtual machine | Copied from `node:26.15.1-trixie-slim` | `/usr/local/lib/node_modules/npm` to `/usr/local/lib/node_modules/npm` |
| `runner-ci-builder`, virtual machine | Copied from `adguard/dnsproxy:v0.87.1` | `/opt/dnsproxy/dnsproxy` to `/usr/local/bin/dnsproxy` |
| `runner-ci-builder`, virtual machine | Copied from `ghcr.io/actions/actions-runner:2.339.1` | `/files/runner` to `/home/runner` |
| `runner-ci-builder`, virtual machine | Copied file | `builder/guest/etc/` to `/etc/` |
| `runner-ci-builder`, virtual machine | Copied file | `builder/guest/vm-network.sh builder/guest/vm-dns.sh builder/guest/vm-job.sh runner/job-started.sh` to `/usr/local/bin/` |
| `runner-ci-builder`, virtual machine | Copied file | `builder/guest/buildkitd.default.toml` to `/home/runner/.docker/buildx/buildkitd.default.toml` |
<!-- END GENERATED: images -->

### The browser

The browser is **Chromium, not Google Chrome**: Google's terms allow no redistribution of Chrome, and these images are public.

- **For your jobs**: the image sets `CHROME` to the Chromium binary and passes it to the jobs, so checks that launch Chrome through `CHROME` use it. A job that launches Playwright's `channel: "chrome"` without reading `CHROME` finds no browser.
- **Same rendering**: the CI checks that it measures text as Chrome does on `ubuntu-latest`.
- **Origin**: Ubuntu 24.04 ships Chromium as a snap only, so it comes from the archive of Linux Mint 22.3 (built on Ubuntu 24.04). It is checked against Mint's signing key and pinned to that one package: the build fails if anything else comes from there.
- **Third-party notices**: `/usr/share/doc/chromium/THIRD_PARTY_NOTICES.html`.

### Node, swap and logs

- **Node**: the runner keeps the versions of the official runner image that are 24 or newer (today Node 24 alone), as bare binaries: no npm, npx or corepack. A job that needs npm installs its own Node.
- **JavaScript actions** all run on them, including those that declare `node20` or older, as on GitHub's runners since Node 20 was removed (2026-09-23).
- **Swap**: the runners have none (`memswap_limit` equal to `MEMORY_MAX`).
- **Logs**: those of the runners and of the proxy rotate, at about 100 MB per container (Docker's `local` driver, which replaces the host's default log driver for this stack only).

## 0. Prerequisites

- **Docker 28.0 or newer** on the host (Dockhand, environment page: engine version). Below that, the host would stay reachable by the jobs: Docker 27 refuses the stack; with Docker 26 and earlier, which ignore the protection, the runner notices at its startup check and refuses to register.
- **Room**: each runner takes up to `MEMORY_MAX` of memory (work folder included) and `CPU_MAX` cores; defaults in the table of step 3. Beyond its memory, a job is killed: it fails, it does not slow the host down.
- **Dockhand 1.0.60 or newer** (Git stacks with variables kept in Dockhand, secrets included).
- **Private repositories only**. At every start, the runner refuses to register if public repositories could send it jobs (repository's visibility, or runner group's setting in organization mode). Before every job, its job-started hook refuses a public repository and a pull request from a fork.

## 1. Runner token (github.com, ~3 min)

At every start, the runner uses a fine-grained personal token to ask GitHub for a just-in-time configuration, valid for that runner and one job.

On GitHub: Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens -> **Generate new token**. Name it `runner-ci`, with an expiration of 366 days at most (the cap an organization sets by default), and note the date. Then set the rights of your case, and nothing else: Metadata, read-only, comes by itself.

### For an organization

One token and one runner set for all its private repositories.

1. **Resource owner** -> the organization.
2. **Repository access** -> **Public repositories**. This is the narrowest choice: the token sees no private repository, and the organization permission is enough.
3. Organization permissions -> **Self-hosted runners: Read and write**.
4. If the organization requires approval, an owner approves the request: organization Settings -> Personal access tokens -> Pending requests. A token created by an owner is approved at once and never shows there.

This template link fills in everything but the repository access ([URL parameters](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens), read 2026-12-05):

`https://github.com/settings/personal-access-tokens/new?name=runner-ci&target_name=<organization>&expires_in=366&organization_self_hosted_runners=write`

**If it leaks**: created by an organization owner, this token can register a runner of its own that would receive the jobs, and their secrets, of every private repository of the organization. Keep it only in the stack's secret variables, with an expiration.

**Runner group**: the organization's group (`Default` unless `RUNNER_GROUP` says otherwise) must not allow public repositories. That is GitHub's default, and the runner checks it.

### For a repository

On a personal account, a runner registers on a single repository, with one token per served repository.

1. **Only select repositories** -> the served repository.
2. Repository permissions -> **Administration: Read and write** (GitHub requires it to register a repository runner).

If it leaks, it only gives administration of that repository.

An organization can limit repository-level runners (organization Settings -> Actions -> General -> Runners): its repository must then be on that list, otherwise GitHub refuses the registration. The organization mode is not concerned: its runner group decides.

## 2. Status token, for the fallback to GitHub (~2 min)

Each workflow of a served repository first asks whether the runner is online, and otherwise goes back to GitHub-hosted runners. That is the job `choose` (step 5), on `ubuntu-slim`: about ten seconds, billed one minute at the lowest rate.

It needs a second, read-only token, the same for every served repository. **Generate new token**, name `runner-ci status`, then:

- **Organization**: Repository access -> **Public repositories**, and Organization permissions -> **Self-hosted runners: Read-only** (it lists the organization's runners). Template link: `https://github.com/settings/personal-access-tokens/new?name=runner-ci+status&target_name=<organization>&expires_in=366&organization_self_hosted_runners=read`.
- **Repository**: the served repositories, with **Administration: Read-only**.

Then store it as the secret `RUNNER_STATUS_TOKEN`:

| Your account | Where | Path |
|---|---|---|
| Organization on GitHub Team or above | Once, as an organization secret | organization Settings -> Secrets and variables -> Actions, access: private repositories |
| Personal account, or organization on GitHub Free | In each served repository | its Settings -> Secrets and variables -> Actions |

On GitHub Free, private repositories do not see organization secrets ([Using secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets), read 2026-12-04).

**Moving to the organization level**: delete the per-repository copies. A repository secret takes precedence over the organization secret of the same name, so renewing the latter would not reach those repositories ([Secrets reference](https://docs.github.com/en/actions/reference/security/secrets), read 2026-12-04).

## 3. Stack in Dockhand (~5 min)

Dockhand follows the browser's language; French labels in brackets.

1. **The repository.** Settings (Paramètres) -> Git -> Repositories (Dépôts) -> Add repository (Ajouter un dépôt): Name `runner-ci`, Repository URL `https://github.com/bowler-hats/runner-ci.git`, Branch `deploy`, Credential None (public repository). Test, then Add repository.
2. **The stack.** Stacks -> From Git (Depuis Git), with:
   - Repository `runner-ci`, Stack name `runner-ci`, Branch **`deploy`**;
   - Compose file path `docker-compose.yml`, Additional env file **`.env.example`**;
   - Enable scheduled sync (Activer la synchronisation planifiée) on, Custom, `*/5 * * * *`;
   - Build images on deploy, Re-pull images, Force redeployment and the webhook off: the images are built and pinned by digest, and GitHub cannot reach the host.
3. **The environment variables**, in the right panel. Set only:
   - `ORG_1=` the organization, or `REPO_1=` the served repository (`owner/repo`);
   - `PAT_1=` the token from step 1, marked as a secret (key icon, Mark as secret);
   - `ALLOWED_ACTORS=` the logins allowed to start jobs on the runner, comma-separated (recommended): yours and your bots', the clock's included (section 8).
4. **Deploy.** Turn Deploy now (Déployer maintenant) on, then **Deploy** (Déployer): Dockhand pulls both images.

Leave the other values as they are: they come from the branch's `.env.example`. Dockhand stores only the secrets and the values that differ from it, so the others follow each release.

**Never set `IMAGE_RUNNER` nor `IMAGE_EGRESS`**, which would replace the pinned images (only for a rollback, section 7).

Good to know:

- The sync every 5 minutes reads a public Git branch, at no cost. Dockhand's cron editor accepts a step on `*` but refuses one on a range such as `7-59/15`.
- A secret reaches the compose through the shell environment, which takes precedence over the env files ([interpolation](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/), read 2026-12-05).

### Settings of the stack (Dockhand variables)

`PAT_1` and one of `ORG_1` or `REPO_1` are required. Change another variable only to depart from the recommended value of the branch's `.env.example`.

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
| `ALLOWED_ACTORS` | empty | Comma-separated logins allowed to start jobs on the runner (for example yours, `renovate[bot]` and the clock's App, section 8); empty: any actor of the served repositories. |
| `RUNNERS_1` | `1` | Number of runners of the first service (organization or repository); above 1, they can reach each other. |
| `RUNNERS_2` | `1` | Number of runners of the second service. |
| `MEMORY_MAX` | `7g` | Memory limit of each runner, its in-memory folders and shared memory included. |
| `CPU_MAX` | `3` | CPU cores of each runner. |
| `PIDS_MAX` | `2048` | Process limit of each runner (a browser and a Rust build run in parallel). |
| `WORK_SIZE` | `4g` | In-memory work folder `/home/runner`: runner copy, checked-out repository, builds. |
| `TMP_SIZE` | `1g` | In-memory `/tmp`. |
<!-- END GENERATED: variables -->

## 4. Verification (~1 min)

1. **On GitHub**: organization (or served repository) -> Settings -> Actions -> Runners shows `docker-<organization or repo>-...` **Idle**.
2. **In the log** of the `repo-1` service (container `runner-ci-repo-1-1`, then `-2`… with `RUNNERS_1` above 1), search for these fixed parts of lines, in this order among others:
   - `startup check`, in `Network: direct egress closed, local network refused and public Internet accepted by the proxy (startup check)`;
   - `just-in-time configuration received` (the line starts with the runner's name, which changes at every start);
   - `Connected to GitHub`;
   - `Listening for Jobs`.

On a mismatch (`MISMATCH network: ...`, public repository, token refused), the runner stops without registering and the message says what to fix. Docker restarts it in a loop; meanwhile the workflows stay on GitHub.

## 5. Job routing (nothing to do)

![Routing: the choose job sends the heavy jobs to the runner when it is online or when choose fails, otherwise to GitHub](docs/job-routing.svg)

Nothing to switch on: the `choose` job of a served repository runs unless the variable `RUNNER_DOCKER` is `no` (case ignored). The heavy jobs read its answer:

```yaml
runs-on: ${{ fromJSON(needs.choose.result == 'success' && needs.choose.outputs.runner || needs.choose.result == 'skipped' && '"ubuntu-latest"' || '["self-hosted","docker"]') }}
```

Light jobs (a comparison, `gh` calls) belong on `ubuntu-slim`, the lowest rate.

### When something is down

- **`choose` itself fails** (the Actions budget is used up and GitHub does not start hosted jobs, or hosted runners are down): the heavy jobs go to the self-hosted runner, so an empty budget does not stop the checks. With no runner online at that moment, they wait in the queue, up to 24 hours.
- **The runner list is unreadable** (missing, expired or refused token, GitHub API down): `choose` does not fail, it answers GitHub, with a warning.
- **A job that gathers the others into a required check** reads the same answer: it goes to the self-hosted runner too when `choose` fails, and runs on `ubuntu-slim` instead of `ubuntu-latest` otherwise.

### Go back to GitHub

Set the variable `RUNNER_DOCKER` to `no`: everything goes back to GitHub without touching the workflows. Once no repository uses the runner, stop the stack.

| Your account | Where to set it |
|---|---|
| Organization on GitHub Team or above | organization Settings -> Secrets and variables -> Actions -> Variables; Repository access: all repositories, or Selected repositories for only some |
| Personal account, or organization on GitHub Free | in each served repository: Settings -> Secrets and variables -> Actions -> Variables |

Source: [Store information in variables](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables), read 2026-12-04.

**Left from an earlier setup**: delete any repository variable `RUNNER_DOCKER`. It overrides the organization's ([Variables reference](https://docs.github.com/en/actions/reference/workflows-and-actions/variables), read 2026-12-04), so a `no` set on the organization would not reach that repository. An organization variable `yes` can be deleted too.

## 6. Another served repository

On the stack:

- **Organization mode**: nothing changes, every private repository of the organization can send jobs to its runners.
- **Personal account, second repository**: it takes the second service. Set `REPO_2`, `PAT_2` (its token, step 1, as a secret) and `COMPOSE_PROFILES=second` in the stack's variables, then redeploy.
- **Beyond two**: one more service and one more network in this repository's compose, through a pull request.

In the served repository, in every case:

- the job `choose`, and a computed `runs-on` on the heavy jobs (step 5); no variable;
- the secret `RUNNER_STATUS_TOKEN` (step 2), unless an organization secret open to private repositories already gives it.

More runners for parallel jobs: `RUNNERS_1`.

**A tool is missing from the image** (another Rust toolchain, another browser): add it to `images/runner/Dockerfile` through a pull request. **Jobs that build Docker images** do not run here, because the runner has no access to the host's Docker: leave them on GitHub, or give them to the builder (section 10).

## 7. Maintenance

### New version

Nothing to do on the host: merging is the only approval.

1. Renovate proposes the bump (runner, base images, fixes); it is reviewed, then merged with a repository version.
2. The CI publishes the images and the GitHub release, then moves the `deploy` branch.
3. Within 5 minutes, Dockhand sees the new compose, pulls the new images and recreates the containers whose image changed.

**Images of several versions** in one release are normal. An image whose files did not change stays pinned at the version it comes from, and its containers go on, unless that version is 7 days old or more, or has a critical vulnerability with a fix.

**A job running at that moment**, in a runner that is replaced or whose proxy is, has 8 minutes to end (the builder's likewise). Meanwhile the other runners of the stack, idle, are stopped, and come back with it.

Past 8 minutes the job is canceled: GitHub shows it at once, or after some 10 minutes for the builder. Rerun it.

**If a deployment runs out of time** (15 minutes, image download included), Dockhand tries again within 5 minutes. That second deployment succeeds but can leave the runners created and not started: check that they run, press Deploy if not.

### Stop by hand

Stop a stack (Stop in Dockhand) when no job runs in it: the proxy stops first, so a job in progress is cut within a minute, and GitHub may show it running for some 10 minutes more.

An idle runner stays listed on GitHub until the stack runs again, or until GitHub removes it.

### Rollback

1. In the stack's variables, set **both** `IMAGE_RUNNER` and `IMAGE_EGRESS` (`IMAGE_BUILDER` and `IMAGE_EGRESS` in the builder stack) to the pinned images of the previous release (its `docker-compose.yml`).
2. Redeploy. The stack keeps these images until you delete the two variables.
3. To follow the `deploy` branch again, delete them and redeploy.

Limits:

- A runner from 1.13.0 on refuses to register behind an older proxy, and no earlier release refuses the public addresses that lead back home (last section).
- Organization mode starts with 1.3.0: roll back no further, or switch the repositories back to GitHub (section 5) and wait for a fix.

### Runner version

Merge Renovate's runner bump with a release of this stack: a just-in-time runner never updates itself, its version follows the image.

GitHub stops sending jobs to a runner version 63 days after a newer one becomes available, and at once after a critical security release ([self-hosted runners reference](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#runner-software-updates-on-self-hosted-runners), read 2026-12-04).

At every start the runner reads that date for its version (`runtime_deprecates_at`) and prints it as a `WARNING` once one is set. Past it, the runner does not register and retries every hour, an idle one stops within 5 minutes, and the served repositories fall back to GitHub.

### Tokens

Renew a token before it expires: `Regenerate token` on its page, the new value in `PAT_1`, then redeploy.

- **An expired token** shows as the runner missing from the list and a container restarting in a loop. The jobs fall back to GitHub in the meantime.
- **The expiration date** of `PAT_1` is printed at every start, as a `WARNING` in the last 30 days. It never prevents a start.
- **For a monitor** that lists the runners, the date is also a label of the runner: `pat-expires-YYYY-MM-DD` (`pat-expires-never` for a token without one). It can warn in time without holding the token.

### Signs to review

- A job that fails only on the runner: missing tool, memory, site outside ports 80 and 443, longer than `JOB_TIMEOUT_MINUTES`, or refused by the job-started hook (its log says why).
- A `WARNING runner … receives jobs until` line in the runner's log: merge the runner bump before that date.
- An Actions bill that goes back up: runner offline, permanent fallback.
- A Trivy finding in the Security tab.

### Stack created when the branch held a `.env`

This only concerns stacks set up with an earlier version of this guide.

1. Check that the branch holds the `.env.example`.
2. In each stack, set Additional env file to `.env.example` (`clock/.env.example`, `backup/.env.example` for the other two), then Deploy.

Dockhand leaves the old `.env` in the stack's folder on the host. The `.env.example` overrides every value both files hold, but a variable later removed from it, or left commented in it, keeps the old value of that `.env`. No variable is in that case on 2026-12-31.

If one is, there is nothing to delete on the host:

- Add it, with an empty value, to the stack's variables in Dockhand, which are read last, then Deploy: the compose file takes its recommended value again. It is not listed there beforehand, since it comes from the host only.
- **Give its real value to a variable the stack needs**, an empty one stops the stack: `PAT_1`, `CLOCK_ORG`, `BACKUP_ORG`, `BUILDER_PAT`, the one you use of `ORG_1` or `REPO_1`, of `BUILDER_ORG` or `BUILDER_REPO`, and `RESTIC_PASSWORD` with `RESTIC_REPOSITORY`.

This comes from the code of Dockhand 1.0.62, read on 2026-12-29; it was not tried in its interface.

## 8. Clock: scheduled workflows that GitHub drops

Since August 2026, GitHub's scheduler loses most scheduled runs: a run is created late or never, before any runner is involved, and nothing in a repository can fix it.

The clock is a small container that starts those workflows itself, in a Dockhand stack of its own (same repository, `clock/docker-compose.yml`). It uses one **GitHub App** of the organization, no personal token. There is no list to maintain: it finds the repositories and their workflows by itself.

**What your workflows need**:

- A `workflow_dispatch` trigger beside `schedule`. An input that is required and has no default makes GitHub refuse the launch (reported).
- Conditions that accept both events. **A run started by the clock has the event `workflow_dispatch`**, not `schedule`: a job conditioned on `github.event_name == 'schedule'` is skipped, and `github.event.schedule` is empty.

### Set it up (~6 min)

1. **Dockhand stack.** Stacks -> From Git (Depuis Git): the repository `runner-ci` of step 3, Stack name `runner-clock`, with the paths below. In the variables, set two values: `CLOCK_ORG=` the organization, and `CLOCK_HC_PING_KEY=` the ping key of your Healthchecks.io project (marked as a **secret** in Dockhand; optional: empty means no monitoring). Nothing else. Deploy. The page opens on the home network: never expose it to the Internet (see "The clock's page").
   - Branch **`deploy`**, Compose file path **`clock/docker-compose.yml`**, Additional env file **`clock/.env.example`**;
   - scheduled sync `*/5 * * * *`, as in step 3.
2. **Create the App, two clicks**, within one hour (past it, start again from the clock page). You must be an owner of the organization.
   - Open `http://<host address>:8787` (`CLOCK_PORT`). Check that the return address the page shows is the one you typed, because GitHub sends the temporary code to it.
   - Click **Create the GitHub App**, then confirm on GitHub.
   - GitHub sends you back to the clock, then to the App's installation page: install it on the organization, on **All repositories** or only those that hold scheduled workflows.
   - **Then let the runners accept it**, when `ALLOWED_ACTORS` is set in the stack `runner-ci` (section 3): add the App's login to it and deploy that stack (details below).
3. **Check, then close the page.**
   - Open the clock page again: it shows the App, the accounts served and ignored, the number of workflows covered and not covered, the time of the last round and the number of problems.
   - In the stack's variables, set `CLOCK_LISTEN=127.0.0.1` and deploy. The clock goes on with its rounds and Healthchecks keeps watching it.
4. **Healthchecks, once (if you set `CLOCK_HC_PING_KEY`).** The `clock` check does not exist before the clock's first signal: after the first round (a minute after the App is created and installed, step 3 shows its time), open the check on healthchecks.io and set its period and grace time (for example 5 minutes and 30 minutes, see Monitoring).

**The App's login in `ALLOWED_ACTORS`** is its address name on GitHub (its name in lowercase, a hyphen for each space) followed by `[bot]`: for example `acme-clock[bot]` when `CLOCK_ORG` is `Acme`.

The comparison is case-sensitive. Without this login, the runners refuse the runs the clock starts: `job refused by the runner: actor "…" not in ALLOWED_ACTORS`.

### The clock's page

**Never expose the server to the Internet**: no port forwarding on the router, no public tunnel. The page is served without authentication. By default its port is published on every interface of the host (`CLOCK_LISTEN=0.0.0.0`), so that your browser reaches it for the creation of the App.

With `CLOCK_LISTEN=127.0.0.1`, it is reachable from the host only (with Docker Engine 28 or later, which drops traffic routed from the network to a port published on the loopback address). To reopen it, use a tunnel from your workstation, then `http://localhost:8787`:

```sh
ssh -L 8787:127.0.0.1:8787 <host>
```

Put `CLOCK_PORT` in place of the second 8787 if you changed it. To create the App again (after emptying the `data` volume), use this tunnel, or remove the variable and deploy.

**What it shows**: counts and account names, no secret. The page and `/status.json` hold **no repository or workflow name**. The names are in two places:

- the log of the `clock` service: each launch (`dispatched on main`), each cancellation, and the list of what is to report, written when it changes;
- the bodies of the `-late` and `-uncovered` checks of Healthchecks.

### The App and its return address

The page sends GitHub the definition of a private App ([registering a GitHub App from a manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest), read 2026-12-11):

- **Name**: `<CLOCK_ORG>-clock` (`CLOCK_APP_NAME` changes it).
- **Permissions**: **Actions: Read and write**, **Contents: Read-only** and **Metadata: Read-only**; no webhook, no event.
- **What the clock keeps**: the App's id, name and key only, in its `data` volume (file mode 600). The client and webhook secrets are dropped.
- **Where it can be installed**: it is created **private to the organization**: it can only be installed there, unless you make it public (next heading).

The return address (`redirect_url`, and the unused webhook address) is `http://<Host>/callback`, built from the `Host` header of your browser's request.

- **Accepted**: a host name, an IPv4 address or an IPv6 address in square brackets, with an optional port. Any other `Host` gets a 400 and nothing is sent.
- **Protected**: the `state` of the flow is tied to that address. A callback that does not come back to it is refused before any call to GitHub.
- **If GitHub refuses a plain `http` address** (not verified): open the page through the tunnel above. Only if the `Host` header still does not give an address GitHub accepts, set `CLOCK_PUBLIC_URL`.
- **Behind a reverse proxy or a tunnel**, whose address the browser's request does not show, `CLOCK_PUBLIC_URL` also overrides it.

### Another account, or an App made by hand

The clock acts only on installations of the accounts in `CLOCK_ACCOUNTS` (comma-separated; empty means `CLOCK_ORG` alone).

**To serve another account** (a personal account, or another organization), the App must first be made public, because a private App can only be installed on the account that owns it ([making a GitHub App public or private](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private) and [modifying a GitHub App registration](https://docs.github.com/en/apps/maintaining-github-apps/modifying-a-github-app-registration), read 2026-12-11).

1. As an owner of the organization: Settings -> Developer settings -> GitHub Apps -> Edit on the App -> **Advanced** in the left sidebar -> "Danger zone" -> **Make public**.
2. Then install the App on that account (link "Install it on an account" of the clock's page) and add the account to `CLOCK_ACCOUNTS`.

The installation page is `https://github.com/apps/<slug>/installations/new`, where `<slug>` is the App's address name, lowercase and without spaces, not its display name. No need to build it: the clock's page sends you there by itself.

**Before you make it public**: anyone on GitHub can install a public App, and once installed elsewhere it cannot be made private again. But the clock ignores every installation of an account that is not in `CLOCK_ACCOUNTS`: it lists it on the page and in the log, and gives it no token.

**Fallback, App made by hand**, if the creation page cannot be used:

1. In the organization's settings (Developer settings -> GitHub Apps -> New GitHub App), create an App with the same three permissions, no webhook, **Only on this account**.
2. Generate a private key, then install the App.
3. Put the key as `app.pem` in the stack's `data` volume (owned by uid 1000, mode 600). Dockhand's interface is not known to do it (not verified): this is the one step that may need a command on the host.
4. Set `CLOCK_APP_ID` to the App's id. When both exist, they win over the file the creation flow wrote.

### Settings

Only `CLOCK_ORG` is required (and `CLOCK_HC_PING_KEY` if you want the monitoring); every other variable keeps the recommended value of the branch's `clock/.env.example`. Never set `IMAGE_CLOCK` except to roll back, as for the runners.

A new version arrives like the runners' (section 7): the CI writes it on the `deploy` branch, Dockhand recreates the container, and the `data` volume stays.

<!-- BEGIN GENERATED: clock-variables -->
| Variable | Default | Description |
|---|---|---|
| `CLOCK_ORG` | **required** | Organization whose scheduled workflows the clock launches and where its GitHub App is created (step 1). |
| `CLOCK_PUBLIC_URL` | empty | Optional override of the address GitHub returns your browser to when the App is created, like `http://192.0.2.10:8787`; empty means built from the `Host` header of the browser's request (step 2). |
| `CLOCK_ACCOUNTS` | empty | Comma-separated accounts the clock serves; empty means `CLOCK_ORG` alone. An installation of any other account is ignored and listed. |
| `CLOCK_LISTEN` | `0.0.0.0` | Host address the clock's page listens on; the default is every interface, for a server on the home network and never exposed to the Internet; the page shows counts and account names only (steps 1 and 3); set `127.0.0.1` once the App is created (step 3). |
| `CLOCK_PORT` | `8787` | Port of the page and of `/healthz`, inside the container and on the host. |
| `CLOCK_APP_NAME` | empty | Name of the App the creation page asks GitHub for (34 characters at most); empty means `<CLOCK_ORG>-clock`. |
| `CLOCK_APP_ID` | empty | Fallback only: id of an App made by hand, whose key is `/data/app.pem`. |
| `CLOCK_GRACE` | `2m` | Wait after a slot before the clock launches it, with its unit (`2m`, `300s`, `1h`); cut to half of the gap to the slot before when that is shorter. The late `schedule` runs of a served slot that this wait lets GitHub create are cancelled (section 8, Duplicates). |
| `CLOCK_HC_PING_KEY` | empty | Ping key of the Healthchecks.io project, to be set at the creation of the stack and marked as a secret in Dockhand; empty means no monitoring (Monitoring). |
| `CLOCK_HC_SLUG` | `clock` | Slug of the main check; the two others are `<slug>-late` and `<slug>-uncovered`. |
| `PANEL_PASSWORD` | empty | Password of the panel (section 11), 12 characters or more, to be marked as a secret in Dockhand; empty means the panel shows nothing. |
| `PANEL_SIGN_PAGE` | empty | Address of the page where the owner signs the pull requests that wait for them; empty means the button opens the pull request. |
| `PANEL_SERVER` | `serveur` | How the board names this machine, in French and masculine (« Runners du serveur »). |
| `PANEL_LISTEN` | `0.0.0.0` | Host address the panel listens on; `127.0.0.1` when the reverse proxy is on the same host. |
| `PANEL_PORT` | `8789` | Port of the panel, inside the container and on the host, for the reverse proxy. |
| `PANEL_REPORT_TITLE` | `Écarts` | Title of the open issue that holds the organization's settings report, if there is one. |
| `PANEL_APP_NAME` | empty | Name of the panel's App (34 characters at most); empty means `<CLOCK_ORG>-panel`. |
| `IMAGE_CLOCK` | `ghcr.io/bowler-hats/runner-ci-clock:<version>@<digest>` | Clock image, pinned by version and digest in the compose of the `deploy` branch; set only to roll back (section 7). |
<!-- END GENERATED: clock-variables -->

### Monitoring (Healthchecks.io, optional)

Set `CLOCK_HC_PING_KEY` at the creation of the stack (step 1): it is the project's **Ping key**, in the Settings of the Healthchecks project. Mark it as a secret in Dockhand, because whoever has it can signal every check of the project.

The clock then signals three checks by slug URL, created by themselves on the first signal ([auto provisioning](https://healthchecks.io/docs/autoprovisioning/), read 2026-12-11).

**Once, in Healthchecks, set the period and grace time of the `clock` check.** Auto provisioning creates it with a period of 1 day and a grace time of 1 hour: a clock that stopped would only be signalled about 25 hours later.

Set, for example, 5 minutes and 30 minutes (the clock signals it every minute). With less than 30 minutes in all, a passing GitHub outage makes the check fail by silence, because a log does not count as a success.

The two other checks need no setting: what the clock sends makes them red or green, and the `clock` check alerts when the clock itself is silent.

### The `clock` check: the clock itself works

Success at the end of each round. Silence means the container is down or stuck. **Failure** once the rounds have failed for 30 minutes in a row; before that, a failed round is only logged on the check, because a short GitHub outage mends itself. The causes:

- key refused, GitHub unreachable after retries, or rate limit hit;
- `no scheduled workflow seen any more` on an account that had some: App uninstalled, suspended, or left without its repositories. An account that lost only some of its repositories is not reported.

While the rounds fail, the workflows still seen are launched, but the two other checks are not updated.

**If you removed the last scheduled workflow of an account on purpose**, take the account out of `CLOCK_ACCOUNTS`, or delete `state.json` in the clock's data folder and restart it.

### The `-late` and `-uncovered` checks: the workflows

- `clock-late`: success when nothing is late; **failure** otherwise, with the list in the body. It names a workflow late, a launch refused, a slot given up after its launch attempts, an error on a workflow that lasts, the cancel of a duplicate that keeps failing, a repository still unreadable 15 minutes later.
- `clock-uncovered`: success when every scheduled workflow is covered; **failure** with the list in the body (see "Not covered" below). It stays red as long as such a workflow exists, which is why it is apart: it never hides a real delay in `-late`.

The compose file also carries the signal's name and period as labels, for a tool that lists the signals to expect from the repository's files. They are written in full: they do not follow a changed `CLOCK_HC_SLUG`.

### How it decides

Every minute, for each workflow that has a `schedule` and a `workflow_dispatch` trigger:

1. **The slot.** The clock works out the latest slot of each `cron:` line.
2. **The wait.** It leaves GitHub the time of `CLOCK_GRACE` (2 minutes by default; at most half of the gap to the slot before, so that a `*/5` schedule is served within its own interval).
3. **The launch.** If no run has served the slot since, it starts the workflow by `workflow_dispatch` on the default branch, once per slot.

After an outage it catches up the last missed slot only, never a burst. A workflow created after a slot is not launched for that slot; editing a workflow does not skip any slot.

**What serves a slot.** Only a `schedule` or a `workflow_dispatch` run on the default branch counts. A pull request, a push or a launch on another branch does not: such a run checks a change and may skip the scheduled work.

**What it watches.** Every 15 minutes it reads again which repositories, workflows and `cron:` lines exist (at every round until an account is served, for instance just after the App is created).

It leaves out archived repositories, workflows disabled by a person, and workflows whose file is not on the default branch, which GitHub never schedules.

**Cron rules.** UTC unless the schedule item has a `timezone:`. POSIX rules: lists, ranges, steps, month and day names; a day of the month and a day of the week that are both restricted match on either.

### Time zones

A schedule item may carry `timezone:` with an IANA name (`Europe/Paris`; [events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), read 2026-12-11): its `cron:` is then read in that zone, daylight saving time included.

- **A local time that does not exist** (the clock jumps forward) advances to the first valid time, as GitHub documents (a 2:30 schedule advances to 3:00).
- **A local time that exists twice** (the clock goes back) is **not documented by GitHub**; this clock's choice: the slot is the first occurrence only. So an hourly schedule has no slot in the repeated hour, and a daily one runs once.
- **Known limit:** in that repeated hour, runs that GitHub would create at the second occurrence of a slot are attached to the first one, so the clock cancels them if they are still queued or running (*Duplicates* below). What GitHub really does in that hour is not documented: if it runs a schedule twice there, that second run is cancelled.

### Not covered

These scheduled workflows are not launched, and are reported in the `-uncovered` check with the reason:

- **No `workflow_dispatch`** trigger.
- **A schedule the clock does not read**: an invalid `cron:`, a `timezone:` that is not an IANA zone name, or a schedule written in another form than GitHub's documented one.
- **An unknown key**, that is a key other than `cron:` and `timezone:` in a `schedule:` item (`tz:` for `timezone:`, for example). GitHub would not read it either, and the clock would otherwise serve the slot in UTC without a word.
- **Disabled by GitHub for inactivity** (`disabled_inactivity`), which happens in a public repository after 60 days without repository activity ([events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), read 2026-12-11).

A repository the clock cannot read is reported in the `-late` check instead.

The form to use is a `schedule:` key in the block under `on:`, with a list of `- cron:` lines. Rewrite in that form an inline `schedule: [{cron: …}]` or one behind an anchor, for example. An inline `on: {…}` that only names an input or a comment `schedule` is reported too.

### Duplicates

When GitHub's scheduler finally creates a run for a slot the clock already served, and that run is still queued or running, the clock cancels it. It never cancels a run of another event.

To see such a run, the clock reads a workflow's runs at every round for 10 minutes after the grace time of a slot, then every 5 minutes until the next slot.

So a `schedule` run created hours after a slot is cancelled within 5 minutes. Created after the next slot, it cannot be told from that slot's own run, and is not cancelled.

### Late (`-late` check)

A workflow is late when two slots in a row went unserved, that is when no run has served it since the second-last slot that is due (a slot is due once older than its grace time).

No period is estimated: a weekday-only schedule is not late over a weekend, nor an office-hours schedule at night.

An error is reported only once it lasts:

- **On one workflow**, after two discoveries (30 minutes): a read that fails, or the cancel of a duplicate that is refused, which has its own timer: a read that works does not reset it.
- **On a repository** that cannot be listed, after two discoveries in a row.

After six launch attempts for the same slot without a `schedule` or `workflow_dispatch` run on the default branch, the clock **gives that slot up**: it is reported in `-late` (`launch of slot ... given up`) until such a run appears or the next slot is served, and the log says it once.

### Errors and rate limits

- GitHub's rate limits are respected (`retry-after`, `x-ratelimit-reset`). One repository in error never stops the others.
- Reads are retried on network errors and 5xx answers.
- **A launch is never retried** on a network error, a timeout or a 5xx, because GitHub may have created the run before the answer was lost. The next rounds read the runs again and launch again only if none appeared, not before 2 minutes.

### What the key allows, if it leaks

The App's private key is in the `data` volume, and nowhere else. Whoever holds it can act as the App on every repository where it is installed:

| It allows | It does not allow |
|---|---|
| **Read all their code** (Contents: read) | Write code or change a branch |
| **Start, restart, cancel, disable, enable or delete workflow runs and their logs** (Actions: write) | Read or write secrets or variables, or change a repository's settings |

**To revoke**: organization Settings -> Developer settings -> GitHub Apps -> the App -> Private keys -> delete the key. Or suspend, uninstall or delete the App. The tokens the key mints last one hour; the key is the only lasting credential.

**To start over with a new key**: delete the App, delete the stack's `data` volume in Dockhand, and let the clock offer the creation page again.

**The container** runs as an unprivileged user, read-only, without capability, on a bridge network of its own. It runs no job code and talks to `api.github.com` and, if monitored, `hc-ping.com` only. Unlike the runners' networks, that bridge is not closed to the local network: it is trusted code, kept small on purpose (Node, no dependency).

## 9. Backup: a full, checked, encrypted copy of every repository

GitHub keeps your repositories, but a suspended organization, a deleted repository or a bad push leaves you with nothing of the rest: issues, pull requests, releases, discussions.

The backup is a container in a Dockhand stack of its own (same repository, `backup/docker-compose.yml`). Every night, it copies in full every repository its own **read-only GitHub App** sees, and pushes the checked copy, encrypted, off the host. Once a month it restores it from there to prove it can be.

No personal token and no list to maintain: **a repository created later is in the next night's copy by itself**.

### What the copy holds

The copy is in `/dump/github/`. The folders below are those of each repository, in `repositories/<name>/`, made by [github-backup](https://github.com/josegonzalez/python-github-backup):

| Folder | Content |
|---|---|
| `repository/` | the git **mirror**: every branch, tag and `refs/pull/*`, with Git LFS objects |
| `wiki/` | the **wiki**, when it has content |
| `issues/` | **issues**, with their comments and events |
| `pulls/` | **pull requests**, with their comments, reviews, commits and details |
| `releases/` | **releases**, with their files |

It also holds the **labels**, the **milestones**, the **discussions**, and the **attachments** that an App can fetch (see Limits).

The stack writes the **configuration** beside them, read with the permissions the App already has:

- `settings.json`, per repository: its settings, its merge settings and its own rulesets;
- `/dump/github/organization-rulesets.json`: the organization's rulesets, once each, with the repositories they apply to.

Those files list what GitHub does not show to the App (`notReadable`), also counted in the success signal and on the status page. Always in that list: who may bypass a ruleset, how an organization's ruleset chooses its repositories, and the security features.

### Where the copy goes

The stack has two volumes:

- **`data`**, private: the App's key (mode 600), the state, restic's cache, the restore test's folder.
- **`/dump`**, the copy itself: a named volume by default (`BACKUP_DUMP_DIR=dump`), or a **host folder** (`BACKUP_DUMP_DIR=/volume1/github-backup`), for example a NAS shared folder that the host's own backup software reads.

Any Docker host that Dockhand manages (a mini PC, a NAS) runs it: nothing in the stack is specific to a machine.

Then pick **one** of two ways to get the copy off the host:

| | A restic repository | `BACKUP_OFFSITE=external` |
|---|---|---|
| Who carries the copy | this stack, every night | the host's own backup software (for example a NAS backup task) |
| To set | `RESTIC_REPOSITORY`, `RESTIC_PASSWORD` | no `RESTIC_REPOSITORY`: the start is refused otherwise |
| Encryption | by restic, with `RESTIC_PASSWORD` | not by this stack |
| Monthly restore test | of the off-site copy | of the **local dump**, which its signal says |

With neither set, the local copy is still made, and the `backup` signal is a failure with the cause `no off-site repository set`, so that the missing destination is never silent.

### With a restic repository

`RESTIC_REPOSITORY` is one of:

- a folder;
- `rest:https://...` (restic's REST server);
- `s3:...`, with its keys `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_DEFAULT_REGION` if needed;
- any other backend restic reaches without an extra program. Neither `sftp:` (the image holds no SSH client) nor `rclone:` is available.

**Without `RESTIC_PASSWORD`, the off-site copy cannot be read**: keep a copy of it away from this host (a password manager).

`RESTIC_PASSWORD`, the cloud keys and the Healthchecks ping key are **Dockhand secrets**, never a value in a file of the repository.

**Protect the destination** from an erasure made with this host's credentials: an **append-only** REST server, or an **object-locked** (versioned) bucket whose key cannot delete. Such a destination works, because the stack only ever runs `init`, `backup`, `snapshots` and `restore`, never `forget` nor `prune`.

### With the host's own backup software

The pass succeeds without restic, and the status page says that the off-site copy is **external and not verified by this stack**.

Set `TZ` to the host's time zone, so that `BACKUP_TIME` and the host's backup task read on one clock. Schedule that task **a few hours after `BACKUP_TIME`**, so that it never carries a copy half written:

- a pass lasts minutes to an hour;
- a failed one is tried again 30 minutes after it ends, three attempts in all: count up to three times its length plus an hour;
- the night summer time begins is an hour shorter.

### If the copy goes to a host folder

The container writes it as the user `BACKUP_UID:BACKUP_GID` (1000 by default; never 0; the image needs no user entry for that id). That user needs write access to the folder:

- **On a Linux host**: make it the folder's owner.
- **On a NAS** (Synology DSM), rights are access lists and owning the folder grants nothing. In File Station, Properties > Permission, add an Allow entry with Read and Write **for that NAS user itself**, applied to this folder, child folders and child files.

On a NAS, also check:

- **Groups**: the container has no group but `BACKUP_GID`. A right the user holds through a NAS group (administrators, for an administrator's account) does not reach it, even when DSM shows it.
- **Deny**: a No access or Deny entry for the user or for that group wins over any Allow.
- **Encrypted shared folder**: it must be mounted before the stack starts.
- **A dedicated NAS user**, rather than an administrator's account, also bounds what the container could reach should it ever escape its two volumes.

When the container cannot write the folder, its log at start, the status page and the night's failure say so, with the folder's owner and the container's ids.

### Set it up (~8 min)

1. **Dockhand stack.** Stacks -> From Git (Depuis Git): the repository `runner-ci` of step 3, Stack name `runner-backup`, then set the variables below and Deploy.
   - Branch **`deploy`**, Compose file path **`backup/docker-compose.yml`**, Additional env file **`backup/.env.example`**;
   - scheduled sync `*/5 * * * *`, as in step 3.
2. **Create the App, two clicks**, within one hour (past it, start again from the page). You must be an owner of the organization.
   - Open `http://<host address>:8788` (`BACKUP_PORT`) and check that the return address the page shows is the one you typed.
   - Click **Create the GitHub App**, then confirm on GitHub.
   - GitHub sends you back to the page, then to the App's installation page: install it on the organization, on **All repositories**, so that a new repository is copied without any gesture.
3. **Check.** Open the page again: it shows the App, the time of the last pass and of the last restore test, the off-site mode, and no secret.
   - The first pass starts by itself: at once if the stack started after `BACKUP_TIME`, else at `BACKUP_TIME`.
   - A few minutes after, the page shows `ok` or the differences found, repository by name and short hash.
4. **Healthchecks, once (if you set `BACKUP_HC_PING_KEY`).** The checks do not exist before their first signal: after the first pass, open them on healthchecks.io and set their period and grace time (see Monitoring). The `backup-restore` check appears after the first restore test (with `BACKUP_RESTORE_DAY=1`, right after the first pass).

Variables of step 1:

| Variable | Value |
|---|---|
| `BACKUP_ORG` | the organization |
| `RESTIC_REPOSITORY`, `RESTIC_PASSWORD` (**secret**) | with a restic repository; add the cloud keys if it needs them (secrets too) |
| `BACKUP_OFFSITE` | `external`, instead of the two above |
| `BACKUP_HC_PING_KEY` (**secret**) | the ping key of your Healthchecks.io project; optional, empty means no monitoring |
| `BACKUP_DUMP_DIR`, `BACKUP_UID`, `BACKUP_GID` | only if the copy goes to a host folder |
| `TZ`, `BACKUP_TIME` | to set the night's time on the host's clock |

**Never expose the server to the Internet**: no port forwarding on the router, no public tunnel. The page's port is published on every interface of the host by default (`BACKUP_LISTEN=0.0.0.0`), so that your browser reaches it with no setting.

The page names the repositories, with a link to each on GitHub; `/status.json` shows counts and short hashes only.

**The App** is private to the organization and named `<BACKUP_ORG>-backup` (`BACKUP_APP_NAME` changes it).

- It has **Contents, Issues, Pull requests, Discussions and Metadata: Read-only**, no webhook, no event, **no write permission and no organization permission**.
- The page keeps the App's id, name and key in the `data` volume only (file mode 600).
- The creation flow, its return address and its protections are those of the clock (section 8).

**Fallback, App made by hand**, if the creation page cannot be used:

1. In the organization's settings (Developer settings -> GitHub Apps -> New GitHub App), create an App with the same five read-only permissions, no webhook, **Only on this account**.
2. Generate a private key, then install the App on all repositories.
3. Put the key as `app.pem` in the stack's `data` volume (owned by `BACKUP_UID`, mode 600). Dockhand's interface is not known to do it (not verified): this is the one step that may need a command on the host.
4. Set `BACKUP_APP_ID` to the App's id. When both exist, they win over the file the creation flow wrote.

### Settings

Only `BACKUP_ORG` is required, then the off-site choice (`RESTIC_REPOSITORY` with `RESTIC_PASSWORD`, or `BACKUP_OFFSITE=external`). Every other variable keeps the recommended value of the branch's `backup/.env.example`. Never set `IMAGE_BACKUP` except to roll back, as for the runners.

A new version arrives like the runners' (section 7): the CI writes it on the `deploy` branch, Dockhand recreates the container, and the volumes stay.

<!-- BEGIN GENERATED: backup-variables -->
| Variable | Default | Description |
|---|---|---|
| `BACKUP_ORG` | **required** | Organization whose repositories are backed up and where the backup's GitHub App is created (step 1). |
| `RESTIC_REPOSITORY` | empty | Restic repository of the off-site copy: a folder, `rest:https://...`, `s3:...` or any backend restic reaches without an extra program (no `sftp:`); empty means no off-site copy by this stack (a failure signal, unless `BACKUP_OFFSITE=external`). Created by `restic init` when it does not exist. |
| `RESTIC_PASSWORD` | empty | Encrypts the off-site copy; required with `RESTIC_REPOSITORY`. Set as a secret in Dockhand and keep a copy away from the host: without it the copy cannot be read. |
| `BACKUP_OFFSITE` | empty | Empty means restic. `external`: the host's own backup software carries the dump folder off-site; the pass then succeeds without restic, the off-site copy is not verified by this stack, and the restore test checks the local dump. |
| `AWS_ACCESS_KEY_ID` | empty | Access key of an `s3:` restic repository; a secret in Dockhand. |
| `AWS_SECRET_ACCESS_KEY` | empty | Secret key of an `s3:` restic repository; a secret in Dockhand. |
| `AWS_DEFAULT_REGION` | empty | Region of an `s3:` restic repository, when it is not the default one. |
| `BACKUP_DUMP_DIR` | `dump` | Where the copy lives (`/dump` in the container): `dump` is a named volume; an absolute path is a host folder, such as a NAS shared folder that the host's backup software reads. |
| `BACKUP_UID` | `1000` | User id the container runs as; for a host folder, a user that can write it (on a NAS, through a Read and Write entry for that user itself in the folder's permissions, not through a NAS group); never 0 (the image needs no user entry for it). |
| `BACKUP_GID` | `1000` | Group id the container runs as, its only group: a NAS group's right reaches the container only through this id. |
| `TZ` | `UTC` | Time zone of the schedule, as a name such as `Europe/Paris`: `BACKUP_TIME` and `BACKUP_RESTORE_DAY` are read on its clock, summer time included (a `BACKUP_TIME` skipped in spring runs just after the gap, one met twice in autumn runs once). Logs and the status page keep UTC times. |
| `BACKUP_TIME` | `02:30` | Time of the nightly pass, as `HH:MM` on the clock of `TZ`; a pass missed because the container was down runs at its next start the same day. |
| `BACKUP_RESTORE_DAY` | `1` | Day of the month (1 to 28) of the restore test (from the restic repository, or of the local dump when the off-site copy is external), after that day's pass; later in the month if the container was down that day. |
| `BACKUP_PUBLIC_URL` | empty | Optional override of the address GitHub returns your browser to when the App is created, like `http://192.0.2.10:8788`; empty means built from the `Host` header of the browser's request (step 2). |
| `BACKUP_LISTEN` | `0.0.0.0` | Host address the page listens on; the default is every interface, for a server on the home network and never exposed to the Internet; the page names the repositories, `/status.json` gives short hashes only (step 1). |
| `BACKUP_PORT` | `8788` | Port of the page and of `/healthz`, inside the container and on the host. |
| `BACKUP_APP_NAME` | empty | Name of the App the creation page asks GitHub for (34 characters at most); empty means `<BACKUP_ORG>-backup`. |
| `BACKUP_APP_ID` | empty | Fallback only: id of an App made by hand, whose key is `/data/app.pem`. |
| `BACKUP_HC_PING_KEY` | empty | Ping key of the Healthchecks.io project, to be set at the creation of the stack and marked as a secret in Dockhand; empty means no monitoring (Monitoring). |
| `BACKUP_HC_SLUG` | `backup` | Slug of the main check; the two others are `<slug>-restore` and `<slug>-attachments`. |
| `IMAGE_BACKUP` | `ghcr.io/bowler-hats/runner-ci-backup:<version>@<digest>` | Backup image, pinned by version and digest in the compose of the `deploy` branch; set only to roll back (section 7). |
<!-- END GENERATED: backup-variables -->

### Monitoring (Healthchecks.io, optional)

Set `BACKUP_HC_PING_KEY` at the creation of the stack: it is the project's **Ping key**. Mark it as a secret in Dockhand, because whoever has it can signal every check of the project.

The backup then signals three checks by slug URL, created by themselves on the first signal ([auto provisioning](https://healthchecks.io/docs/autoprovisioning/), read 2026-12-11), with a period of 1 day and a grace time of 1 hour.

**Once, in Healthchecks, set the period and grace time of each check**:

| Check | Period | Grace time | Why |
|---|---|---|---|
| `backup` | 1 day | 3 hours | a pass may last long, and the grace time counts from the `/start` signal |
| `backup-attachments` | 30 days | 1 day | its silence is already the `backup` check's alert: shorter delays would send the same alert twice |
| `backup-restore` | 31 days | 1 day | the test is monthly |

As for the clock, the compose file carries the name and period of the `backup` signal as labels, written in full: they do not follow `BACKUP_HC_SLUG`.

**`backup`** (`BACKUP_HC_SLUG`) follows the nightly pass. Silence means the container is down.

- `/start` when the pass begins: Healthchecks then shows how long it takes.
- Success at its end. The body counts what disappeared from GitHub since the last check, what the copy keeps that GitHub no longer has, and the settings GitHub does not show to the App.
- A `log` signal for a failed attempt that will be tried again: it does not change the check's status.
- **Failure** at the last attempt, with a short cause, and what is missing in the body.

The causes of a failure: a difference between the copy and GitHub, a repository whose copy failed, GitHub unreachable, the App not installed, the restic repository unreachable or its password wrong, `no off-site repository set`.

**`backup-restore`** does the same for the monthly restore test, and gives its source: the restic snapshot, or the local dump when the off-site copy is external.

### The `backup-attachments` check

It **fails once for each attachment the tool could not fetch**, so that you can keep a copy of the file elsewhere. Its body **names each new one: repository, issue, pull request or discussion number, and link**. It reaches only you, in the Healthchecks e-mail; the log and the status page count them only.

Healthchecks e-mails a change of status only, so a second failure in a row would reach nobody. Hence its rhythm:

- **One signal per night at most**, and always a success the night after an alert. The first alert of a new stack waits for a first success, one night.
- **What is new the night after an alert** is counted in that success and named by the alert of the following night. The same goes when the pass failed before reading the copy (said in the body).
- **Never twice for the same attachment**: the state remembers a hash of repository, item and address, no address and no name. It does so only once Healthchecks recorded the alert; an alert not delivered is sent again, after a success in between.
- **A long list**: an alert names as many as its body holds (about 80 kB). The next alert, two nights later, names the others, which the body says.

### What happens every night

![A night of the backup: GitHub is copied, the copy is checked, then sent off the host; a failed pass is tried again 30 minutes later, three attempts in all; once a month the off-site copy is restored and compared](docs/backup-night.svg)

The pass starts at `BACKUP_TIME`: 02:30 by default, on the clock of `TZ`, UTC by default. If the container starts after that time and no pass was made that day, it starts at once.

1. **Copy** each repository.
2. **Check** each copy against GitHub (next heading).
3. **Record** in the copy what each repository was checked against (`/dump/github/checked.json`): GitHub's branches, tags, items and release files at that moment, and the hash of the configuration files.
4. **Send** the copy to the restic repository: `restic init` if it does not exist yet, then `restic backup` of `/dump`, with the host `runner-ci-backup` and the organization as tag.
5. **Signal** the result to Healthchecks.

One repository in error never stops the others: the pass fails at the end, and the copy made so far is still pushed.

**A failed pass is tried again 30 minutes later, three attempts in all**, and only the last one signals a failure: a short GitHub or network outage raises no alarm. A retry past midnight still belongs to its night: the next night runs at its time.

**The record** is removed when a pass starts, so that a pass stopped half-way leaves none. If it cannot be written, the pass fails, but the off-site copy is still made.

### What fails a pass

Any of these fails the pass, with what is missing on the status page and in the failure signal:

- **Git**: `git fsck --full` fails on the mirror, or its branches and tags do not equal GitHub's (`refs/pull/*` are not compared).
- **An item is missing**: **every issue, pull request and release GitHub lists must be in the copy**, by number and tag. An issue or pull request list the repository turned off is not asked for.
- **An item's file does not hold it**: empty, cut short, or another item's.
- **A release file** is missing or not at its size. One cut short is removed, so that the next attempt fetches it whole.
- **The tool skipped something with only a warning**: release files, discussions, pull request reviews, cross-references, an unavailable repository.
- **A git fetch failed and the tool ignored it**: the wiki, Git LFS objects. A small `git` wrapper records them.
- **Settings or rulesets cannot be read**. Their last good file stays.

**Rulesets on a free plan**: a private repository there has none, which is no failure. If rulesets were copied before such a plan, the pass fails until you move the repository's `settings.json` away.

### What is only counted

These never fail a pass:

- **Deleted on GitHub, still in the copy** (an issue deleted or transferred, a release deleted): it **stays in the copy**, as a backup should, and the success signal counts it (`kept in the copy, no longer on GitHub`).
- **`LFS objects GitHub no longer has`**: the history points to an object, but GitHub's server answers 404 for it alone. Nobody can fetch it; the success signal and the status page count it. Any other LFS error fails the pass.
- **What disappeared since the last good check of a repository**, since a deletion is usually wanted.

What counts as disappeared:

- a tag deleted or moved, an issue, a pull request or a release deleted, a repository no longer listed;
- a branch deleted or rewritten, when nothing in the copy holds its commits any more. One deleted after its merge is usually not listed: the copy keeps the last commits of every pull request.

The status page names them with their date and, for a branch or a tag, the commit it was at; the log, `/status.json` and the success signal count them. The names are kept in `/data/seen.json`, private. The first night only takes note.

### What is kept out of the copy and the logs

- **Repository names**: only a short hash (`repo-3fa9c1`) stands for a repository in the log, `/status.json` and the `backup` and `backup-restore` signals, because logs may be shared and a repository may be private. Only the `backup-attachments` alert and the status page, served on the home network only, name it; the page gives its short hash beside it.
- **The installation token** github-backup writes in each mirror's remote, and the error logs of git-lfs that quote that address (`lfs/logs/`): removed after each repository's copy, even failed or stopped, and again when the container starts.
- **The git locks a killed run left** (`config.lock`, `packed-refs.lock`, a ref's lock): removed at the start of the container and of each pass.
- **The repositories' webhooks**: github-backup is never run with `--all`, which includes them. They need a permission the App does not have, and GitHub's refusal (403) would stop the run.

### Monthly restore test

It runs on `BACKUP_RESTORE_DAY` (the 1st by default), or the first day after it when the container was down, after that day's pass and its retries. The first one follows the first pass made on or after that day (the very first pass, with the default day 1).

1. The latest restic snapshot of **`RESTIC_REPOSITORY`** (never the local copy) is restored into `/data/restore-test`, emptied before and after. When the off-site copy is external, the local dump is tested in its place.
2. `git fsck --full` runs on every restored mirror.
3. The branches, tags, items, release files and configuration files are compared with the record of the pass that made that copy (`checked.json`), not with GitHub as it is later.

So a pull request merged or an issue opened since the pass is no difference; a branch or a file the copy lost is, and so is a configuration file changed since the pass wrote it. The test never changes what it reads: a release file of the wrong size is only reported.

**A failed test runs again after the next night's pass**, every night until one succeeds, so that its check turns green by itself once the cause is gone. A test run again before `BACKUP_RESTORE_DAY` does not stand for that month's.

Two special cases:

- **A repository that pass did not check** (its copy failed that night, or it left the organization): `git fsck --full` alone checks its mirror, counted apart. Its settings file is checked too if that pass wrote it.
- **A copy without a record** (made before the record existed, or by a pass stopped half-way): it is compared with GitHub as it is now.

### Started by another scheduler

By default the image runs in the mode `serve`: scheduler, status page, `/healthz`. An external scheduler (the NAS's, a cron) can launch one of two other modes, with the same environment and volumes:

- `once`: one nightly pass, then exit, code 1 on failure;
- `restore-test`: one restore test, same.

Use them **instead of** `serve`, never next to a `serve` container: two passes would write the same copy. The signals are sent in all modes.

### Limits

- **Attachments.** In a *private* repository, an App's token gets the **images** (through GitHub's Markdown API), but **documents, videos and other files are not fetched** (the tool's own limit, [issue 477](https://github.com/josegonzalez/python-github-backup/issues/477)). They are listed as missed (`backup-attachments`) and stay on GitHub only. A classic personal token would fetch them, but it reads everything its owner reads: not done here.
- **No prune.** The stack never removes a restic snapshot: the repository grows with every night. Prune by hand, rarely, from another machine with full credentials (`restic forget --keep-daily 14 --keep-monthly 12 --prune`). This container's credentials may be unable to delete, by design.
- **Items** are compared with GitHub at the time of the check: an issue opened during the few minutes of a pass shows as missing, and the next attempt or night clears it.
- **Wikis** are never compared with GitHub (no API lists their pages). One that GitHub answers as empty or unreachable when the tool first asks (`git ls-remote`) is skipped without error: its last copy stays, and the next night fetches it.
- **Verified on a real organization since 2026-12-16**: the nightly pass, and a restore test of the off-site copy checked with `tools/backup-check.py`. Some behaviors are still verified by the tests of the repository only.

**Not copied**:

- webhooks and their secrets, security advisories;
- Actions secrets, variables and workflow runs;
- packages, projects, forks' network;
- most of the configuration: who may bypass a ruleset, classic branch protections, the security features, Actions permissions, environments, deploy keys, collaborators and teams, the organization's own settings. Only the repositories' settings and rulesets are copied, and the organization's rulesets that apply to at least one repository.

Nothing puts the configuration back by itself.

### Disk, memory and processor

- **Disk**: the local copy takes the size of the dump (every repository in full), in `/dump`. The restore test restores it all again into the `data` volume: **free space equal to the dump size in that volume**, on top of the dump.
- **Memory**: 1 GB (restic's index and `git fsck`). Raise `mem_limit` in the compose for a very large dump.
- **Processor**: a relative weight (`cpu_shares: 512`, half the default), not a cap. When the processor is busy, a container at the default weight gets twice the backup's share; the NAS's own services, outside Docker, are not weighed against it.
- **Docker**: no particular version, unlike the runner (it runs on Docker 24).

**On some NAS** (Synology's among them), the kernel lacks the CFS bandwidth control:

- A cap (`cpus:`) is left out on purpose: Docker would refuse to create the container ("NanoCPUs can not be set"). The clock keeps one (`cpus: 0.5`), so it stays on a host with that control.
- Docker may also drop, with a warning, the process limit (`pids_limit`, without a `pids` controller) and the swap limit (`memswap_limit`, without swap accounting: swap is then unbounded). The container still starts.

### Outage procedure

Start from the last night's dump folder. **When the host itself is lost**, first get that folder back:

- from the restic repository, on any machine that has the password: `restic -r <RESTIC_REPOSITORY> restore latest --target <folder>`;
- or, when the off-site copy is external, with the host's backup software.

Then check it, on any machine with git and Python 3:

```sh
python3 backup-check.py <folder>
```

This is this repository's [`tools/backup-check.py`](https://github.com/bowler-hats/runner-ci/blob/main/tools/backup-check.py): fetch it while the network is there. It reads only and needs no network. It gives the same verdict as the restore test, repository by repository, against the record of the pass that made that copy (`github/checked.json`).

Then find your case below, from the most frequent to the worst.

### A branch or a tag was deleted

Minutes, no full restore needed.

1. **Before the next pass**, push the branch back from the mirror: `git -C <dump>/github/repositories/<name>/repository push https://github.com/<org>/<name>.git <branch>`.
2. **After it**, the mirror no longer has the branch, but often still holds its commits. Push the commit the status page gives: `git -C <the same folder> push https://github.com/<org>/<name>.git <commit>:refs/heads/<branch>`, or `<commit>:refs/tags/<tag>`.
3. **If git no longer finds the commit**, do the first gesture from an off-site copy of an earlier night. Git's next cleaning spares only what entered the copy less than two weeks ago.

When the branch or the tag still exists, give the old commit a new name: GitHub refuses to move it back.

### An issue, a pull request or a release was deleted

It stays in the copy: read its JSON file (`issues/N.json`).

A file the pass calls empty or unreadable is written again by the next pass when GitHub still has the item. When it no longer does, take the file back from an earlier off-site copy, or delete it to accept the loss.

### GitHub is down for a few hours

Nothing to restore: the pass is tried again, then signals `backup` as a failure (or, if GitHub is unreachable at that hour, the missing signal alerts you), and the next night copies again. Meanwhile the code can be cloned from the mirror on the local network.

### The organization is suspended or lost for a long time

Each `repositories/<name>/repository` is a bare mirror. Code, branches, tags and history come back identical:

1. Create a repository of the same name in a **new organization** (or another forge).
2. Push its branches and tags: `git -C <mirror> push --mirror <new address>`. GitHub refuses `refs/pull/*`: push `refs/heads/*` and `refs/tags/*` then.
3. Push the Git LFS objects: `git lfs push --all <new address>`.
4. Upload the release files again, from `releases/<tag>/`.
5. Set the configuration back, by hand or by a script (table below). Create secrets, variables and Apps anew.

**Issues, pull requests, releases and discussions** are JSON files that do not come back by themselves: `issues/N.json`, `pulls/N.json`, `releases/<tag>.json`, `discussions/N.json`. A script can recreate them, as its own items with the original author and date in their text. Or keep them as a readable archive: a pull request's code is already in the history.

| Configuration file | What to know |
|---|---|
| `organization-rulesets.json` | each ruleset with its rules and its `repositories`; choose again who may bypass it; a rule that names a repository by its number finds it by the `id` in the old `settings.json` |
| `settings.json` | `repository` and `merge` use the names of GitHub's REST API; `rulesets` are those of the repository alone |

### Try it once

Without creating anything on GitHub:

1. Get the last copy back from the off-site copy onto another machine, as for the loss of the host. Pick a version the host's backup software made after the end of a pass, and a copying tool that keeps empty folders: a mirror needs its empty `refs/` folders.
2. Run `tools/backup-check.py` on it.
3. Rebuild one repository from it: `git clone --mirror <folder>/github/repositories/<name>/repository /tmp/check.git`, then `git -C /tmp/check.git log -1`.

### What the key allows, if it leaks

The App's private key is in the `data` volume, and nowhere else. Whoever holds it can act as the App on every repository where it is installed, private ones included:

- **It allows** to **read all their code, issues, pull requests, discussions and metadata**.
- **It does not allow** to write anything, read or write secrets or variables, run workflows, or change a repository's or the organization's settings.

**To revoke**: organization Settings -> Developer settings -> GitHub Apps -> the App -> Private keys -> delete the key. Or suspend, uninstall or delete the App. The tokens the key mints last one hour; the key is the only lasting credential.

**To start over with a new key**: delete the App, delete the stack's `data` volume in Dockhand, and let the page offer the creation again.

**The secrets of the copy**: with `RESTIC_PASSWORD` and the repository's credentials, a reader reads the whole off-site copy, and one whose credentials can delete can destroy it. Hence the append-only or object-locked destination.

**The dump folder holds everything in clear**: give it the permissions of the data it holds (a host folder readable by the host's backup software only).

**The container** runs as an unprivileged user, read-only, without capability, on a bridge network of its own. It runs no job code: it is trusted code, kept small on purpose (Node, one pinned Python package installed by hash, restic checked against its release hashes). It talks only to:

- `api.github.com`, `github.com` (git and LFS) and GitHub's download hosts (release files and attachments, `objects.githubusercontent.com` and the like);
- `hc-ping.com` if monitored, and the restic repository.

Unlike the runners' networks, that bridge is not closed to the local network: a destination on the home network must stay reachable.

## 10. Builder: jobs that need Docker

The runners of step 3 have no Docker, on purpose: a job that could reach the host's Docker would own the host. The builder takes those jobs (image builds, `docker compose` trials, containers) without that right.

A job asks for it by its own label, alone: `runs-on: docker-vm`. Private repositories only, checked at every start and before every job, as for the runners.

Each job gets a virtual machine of its own, started from a read-only disk, where it is root and has its own Docker. When the job ends, the machine powers itself off and everything it did is gone; then a fresh one starts and waits.

The container around it is as closed as the runners': no privilege, the processor's virtualization (`/dev/kvm`) as its only device, the same proxy as its only way out.

### Before you start

- **Hardware virtualization** on the host: the file `/dev/kvm` must exist (Intel VT-x or AMD-V, turned on in the machine's firmware). Without it, the stack does not start.
- **Memory and processor**: `BUILDER_MEMORY_MAX` and `BUILDER_CPUS` cores for each machine, waiting or not.
- **Disk**: about 2 GB for the images, plus what a job writes, up to 40 GB, given back when it ends.
- **A host restarted after its kernel updates**, about once a month: the host's kernel is the wall between a job and the host, and its fixes only apply once restarted. The builder's log warns when the host has been up for more than 35 days.

### Set it up (~4 min)

1. **Dockhand stack.** Stacks -> From Git (Depuis Git): the repository `runner-ci` of step 3, Stack name `runner-builder`, with:
   - Branch **`deploy`**, Compose file path **`builder/docker-compose.yml`**, Additional env file **`builder/.env.example`**;
   - scheduled sync on, Custom, `*/5 * * * *`.
2. **Environment variables.** Set two values, then turn Deploy now on and **Deploy**:
   - `BUILDER_ORG=` the organization (or `BUILDER_REPO=` one repository, `owner/repo`);
   - `BUILDER_PAT=` a token made as in step 1, marked as a **secret** (key icon);
   - recommended, as for the runners: `BUILDER_ALLOWED_ACTORS=` the logins allowed to start jobs.
3. **Check.**
   - The log of the `builder` service shows, in this order among others, `startup check`, `just-in-time configuration received`, `system ready`, then `Listening for Jobs`.
   - In the organization (or repository) -> Settings -> Actions -> Runners, `builder-...` is **Idle** with the label `docker-vm`.

### Settings

<!-- BEGIN GENERATED: builder-variables -->
| Variable | Default | Description |
|---|---|---|
| `BUILDER_PAT` | **required** | Fine-grained token of `BUILDER_ORG` or `BUILDER_REPO`, made as in step 1, to be marked as a secret in Dockhand; the token of the runners' stack serves too when both serve the same organization. |
| `BUILDER_REPO` | empty | Private repository served, as `owner/repo` (repository mode). |
| `BUILDER_ORG` | empty | Organization served (organization mode); exactly one of `BUILDER_ORG` or `BUILDER_REPO`. |
| `BUILDER_ALLOWED_ACTORS` | empty | Comma-separated logins allowed to start jobs in a machine; empty: any actor of the served repositories. |
| `BUILDER_GROUP` | `Default` | Organization mode: runner group the machines join; it must not allow public repositories (checked at every start). |
| `BUILDER_PREFIX` | `builder` | Start of the runner names, `<prefix>-<organization or repo>-<container>-<random>`; the label stays `docker-vm`. |
| `BUILDERS` | `1` | Number of machines, that is of Docker jobs at the same time. |
| `BUILDER_CPUS` | `4` | CPU cores of each machine (a whole number). |
| `BUILDER_MEMORY_MAX` | `9g` | Memory limit of each container; its machine gets 1 GB less (8 GB by default, as GitHub's own runners for private repositories). |
| `BUILDER_JOB_TIMEOUT_MINUTES` | `60` | Longest job, in minutes: beyond it, the machine is stopped. |
| `BUILDER_NAME_SERVERS` | `https://1.1.1.1/dns-query,https://8.8.8.8/dns-query` | DNS servers the machines ask, over HTTPS: comma-separated, 4 at most, each on a public IPv4 address, port 443, with a certificate valid for that address (not only for a name). At each start, a server that does not answer, refuses or shows another certificate is left out and named in the log (`name servers that do not answer`). A private address is refused: a machine never reaches the local network. |
| `IMAGE_BUILDER` | `ghcr.io/bowler-hats/runner-ci-builder:<version>@<digest>` | Builder image, pinned by version and digest in the compose of the `deploy` branch; set only to roll back (section 7). |
| `IMAGE_EGRESS` | `ghcr.io/bowler-hats/runner-ci-egress:<version>@<digest>` | Proxy image, the same as the runners', pinned likewise; set only to roll back. |
<!-- END GENERATED: builder-variables -->

### What it guarantees, and what it does not

**A job cannot reach the host, the local network or another job.** It has another kernel, another disk, and a way out that only leads to the public Internet, over HTTP and HTTPS (ports 80 and 443; no SSH, no other port). The CI tests it on the real stack before every release (`tests/builder-test.sh`).

With several machines (`BUILDERS`), their containers share a network where none accepts a connection. A job that opens a UDP socket could still receive datagrams from another machine's job.

**Nothing a job writes stays on the host's disk.** What the machine writes goes to a file encrypted with a key that is only ever in memory, and whose name is removed once the machine runs. Two logs remain:

- **The container's** keeps the start of the machine, then only a few fixed texts (connected, a job started, how it ended, a crash). The job's own log is on GitHub.
- **The proxy's** keeps the addresses asked: the IP address alone for HTTPS, the full address for plain HTTP (100 MB at most, the oldest dropped). A refused address that leads back home is not written.

**What remains**: a flaw in KVM or QEMU would let a job out of its machine, into a container without privilege. The processor's own virtualization is hidden from the machine, which closes the ground of most published escapes. Updates do the rest: images rebuilt at every release, host restarted.

**No cache is kept from one job to the next**: base images are downloaded again each time, from Google's mirror of Docker Hub first (Docker Hub limits anonymous downloads per address).

### Secrets, and publishing an image

A secret given to a job is within that job's reach, here as anywhere, and within the reach of whoever controls the host. To publish an image from here, use two jobs:

1. Build it in a first job without any write right.
2. Push it in a second one, which gets a machine of its own, runs no code of the repository and holds only that job's token (`packages: write`), which expires with it.

Until then that token can also overwrite a tag or delete a version of the packages that repository may write. An image already installed by digest does not change.

## 11. Panel: the live board of the organization

The panel is one screen, in French, made for a wall monitor. It never writes anything: nothing can be launched, signed or changed from it. It shows:

- which runner and which builder of this server is at work and on what (the image being built, by name);
- what runs on GitHub's machines, and what waits in the queue;
- which pull requests wait for their owner's signature, private repositories included;
- what is broken, the last versions released, how many points of the registers wait for a decision;
- in a second view, where each project stands.

Pointing at anything shows its detail. A click opens it (job, steps, pull request, repository); every link goes to GitHub or to the page concerned.

It is the second service of the clock's stack, from the same image, with a **GitHub App of its own**: a rate limit reached by one never stops the other.

### Set it up (~5 min)

1. **An HTTPS address.** The panel answers only behind a reverse proxy that serves it over HTTPS. **Keep the address to the home network or a VPN**: the board names private repositories. Set the proxy to:
   - point at `http://<host address>:8789` (`PANEL_PORT`);
   - pass the `Host` header on, and set `X-Forwarded-Proto: https`;
   - not buffer the answers (the live stream says so by `X-Accel-Buffering: no`).
2. **The variables.** In the clock's stack, set `PANEL_PASSWORD` (12 characters or more, marked as a **secret** in Dockhand) and, if you have one, `PANEL_SIGN_PAGE`; deploy. Without a password the panel shows only what to set, and the clock works the same.
3. **Create its App, two clicks.** Open the address, enter the password, then **Créer l'appli**: GitHub asks to confirm the name and sends you to the installation. Choose the organization and **All repositories**. The board appears within a minute.

The settings are with the clock's (section 8, Settings).

**Password**: a new one signs every screen out. Ten wrong passwords in ten minutes close the login for the rest of them, without touching the screens already in.

### What its App reads

The App reads, and only reads: Actions, Checks, Issues, Metadata, Pull requests, and the organization's self-hosted runners. Of the files of the repositories, it reads three only, by GitHub's "Single file" right; the rest of the code is out of its reach:

- `dev/AVANCEMENT.md` and `dev/AVANCEMENT-clos.md`, the registers of the projects;
- `etat-voulu.json`, where the renewal dates of the report come from.

GitHub does not accept that last right in the creation form, so **it is added once the App is installed**:

1. In the App's settings, open "Permissions & events", then "Repository permissions", and set "Single file" to read-only, with the three paths.
2. Accept the request on the installation: organization Settings, "GitHub Apps", "Configure".

Until then the view of the projects stays empty and the renewal dates are incomplete, without a page or a gesture; everything else works.

### What the board needs, and how fresh it is

Some parts need a form, and do without when it is missing:

| Part | What it needs |
|---|---|
| Registers | the maintainers' format: a table whose first column is `ID`, the status last |
| Settings report | an open issue titled `PANEL_REPORT_TITLE` |
| Month's spending | a `depenses` entry in the hidden state comment of that same issue (shape: `readSpending` in `images/clock/panel/report.mjs`) |
| Week of the Claude plan | an open issue titled `Forfait Claude` in the same repository, rewritten by a computer signed in to Claude (shape: `readPlan` in the same file) |
| Why a pull request waits | a line `À valider par <owner> : <reason>` or `Risk: <reason>` |
| What a pull request does | the first sentence of its section `## Détail (français)` |
| Version of a repository | the file `.changes/vX.Y.Z.md` its last merged pull request added |

**The spending card** covers GitHub, the review judge, and the API credit the sessions of Claude may spend. The entry holds figures, dates and the name of GitHub's product only. A figure missing or more than seven hours old is said in words.

**Its last line is the week of the Claude plan**: the share used and the reset, no key. Past three hours the share is shown in grey as a floor, past the reset not at all. Without that issue the line reads `non relié`.

**How often it reads GitHub**: every 5 seconds or so while a screen is open, slower when the App's quota runs down; every 5 minutes with no screen open. An answer that did not change costs nothing of the quota (conditional requests).

**When nothing new comes**, the board says so in its first corner, with the reason: GitHub's rate limit and when it ends, a key GitHub refuses, or a panel that does not answer. A repository it cannot read counts as a problem, so that silence is never taken for good health.

### What the key allows, if it leaks

The key of the panel's App is in the `panel` volume, and nowhere else. Whoever holds it can read what the panel reads: the names of the private repositories, their pull requests, issues and job logs, and the three files above. Nothing can be written with it.

**To revoke it**, delete the App on GitHub: organization settings, GitHub Apps, the panel's App, **Advanced**, **Delete GitHub App**.

**For a new one**: take the stack down in Dockhand (containers removed, not only stopped), delete the `panel` volume (not `data`, which is the clock's), deploy, and create the App again as above.

## What the stack guarantees, and what it does not

Egress rules of the proxy (`images/egress/squid.conf`):

<!-- BEGIN GENERATED: egress -->
- Ports allowed: `80`, `443`, and only `443` through a tunnel (`CONNECT`); any other port is refused.
- Destinations refused, checked on the address the proxy resolves itself: `212.27.38.253`, `212.27.40.253`, `212.27.40.254`, `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/3`, `::/128`, `::1/128`, `64:ff9b::/96`, `fc00::/7`, `fe80::/10`, `ff00::/8`, the connection's own public address (learned at the start, then followed), and the proxy's own addresses.
- Everything else, that is the public Internet, is allowed.
<!-- END GENERATED: egress -->

The guarantees below are tested (`tests/network-test.sh`, `tests/token-test.sh`). The CI replays these tests on every pull request that changes a file they or the images use, and before every publication.

### Network

**Guaranteed**

- A job reaches neither the local network, nor the host, nor other containers, even when ignoring the proxy (internal IPv4-only network, Docker 28 isolated mode). That includes the jobs of the other service: one network per service.
- Through the proxy, it reaches the public Internet over HTTP(S) only. Every private address is refused, even behind a public name.

**Not guaranteed**

- A container's isolation is not that of a virtual machine: a kernel flaw remains a risk. Keep the kernel and Docker up to date.
- Above one runner per service (`RUNNERS_1`), the runners of the same service can reach each other. In organization mode they serve every private repository, so jobs of different repositories can too.

### Public addresses that lead back home

**Guaranteed** (`tests/egress-test.sh`): the proxy also refuses the connection's own public address, with every name that points to it, and the addresses some routers or their television boxes answer. So a job that calls one of your own services by its public name is refused too.

The proxy asks two public services (Cloudflare, Amazon) for the connection's address before it starts, then every 2 minutes. Every runner checks the refusal before it registers.

**Not guaranteed**

- **A service of yours published through a third party** (a tunnel, a content network), or reached through a server elsewhere, stays reachable as from the Internet: its own sign-in protects it.
- **After a change of address**, the new one is refused within 2 minutes or so, and a tunnel already open stays open.
- **A second Internet connection**, or a VPN the proxy goes out through, hides the address that leads home: only the one the two services see is refused.

### Jobs, secrets and images

| Guaranteed | Not guaranteed |
|---|---|
| The code of the jobs does not read the runner token (fresh environment under the `runner` user) | A job's code sees that job's GitHub token and the secrets the workflow passes it, as on GitHub |
| Nothing from a job survives into the next: work folder in memory, read-only filesystem, container restarted, just-in-time runner valid for one job | A job sent to the runner when it goes down right after the choice waits in the queue (up to 24 h): rerun it |
| A job that runs longer than `JOB_TIMEOUT_MINUTES` (6 h by default) is stopped with its runner | Within that time, a job uses the runner's processor and memory as it likes, up to `CPU_MAX` and `MEMORY_MAX` |
| The image pulled is the one the CI built, tested and scanned (digest of the release compose) | The code of this repository, its CI and the actions it calls is trusted (below) |

A runner whose registration GitHub dropped before any job is stopped and restarted fresh.

**Who can start a job.** Before every job, the job-started hook of the image refuses a public repository, a pull request or a run coming from another repository (a fork), and any actor outside `ALLOWED_ACTORS` when it is set. The workflow cannot change it.

**What passes the hook**: a workflow started by a comment on a fork's pull request runs the default branch's code, and passes unless `ALLOWED_ACTORS` filters the commenter. Such a workflow must not check out the fork's code.

**Trust in this repository**: whoever takes control of it makes its code run on the host, within 5 minutes, through the `deploy` branch. What reduces that risk:

- review of every bump, and no automatic merge;
- actions pinned by digest;
- CI jobs that hold publishing rights run no file of the repository: they push what jobs without any right built and tested.
