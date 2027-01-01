# Changelog

Newest version first. Each version: `## vX.Y.Z (YYYY-MM-DD)`, then two sentences.

## v1.16.0 (2027-01-01)
Panel: a card gives the month's GitHub spending, the estimated cost of the judge and of the sessions' API credit and, when a computer signed in to Claude writes it, the share of the Claude plan's week, orange near a limit and red once it is reached. All of it is read from issues the panel already reads, so its App gets no new permission; an old figure is said in words, or as a floor ("at least") for the plan, and the plan reads "non relié" until something writes it.
Panel: the creation page asks for the App without its right on a few files, which GitHub refuses there; the page and the guide say where to add it afterwards, for the view of the projects. When GitHub refuses a request, the logs of the panel, the clock and the backup now give its reason and not only "Validation Failed", and never the one-time code of an App's creation.

## v1.15.0 (2026-12-31)
The clock and the backup say, as labels in their compose file, which Healthchecks signal they must send and how often. A stack installed without its monitoring key is thus reported instead of staying silent.
The backup reads the file of every issue, pull request and release of the copy, and its status page names what disappeared from GitHub since the last check (branches, tags, items, repositories). An empty file counted as a good copy, and an unwanted deletion went unseen.

## v1.14.1 (2026-12-31)
A new version now lets a job in progress end, up to 8 minutes, before it replaces its runner, its proxy or its virtual machine; an idle runner still stops at once. Until now an update that replaced one of them cut the running jobs, a publication included; the version that brings this change still does, one last time.

## v1.14.0 (2026-12-30)
Clock stack: a second service, the panel, shows on one live screen what runs, waits, fails and needs the owner's signature across the organization, down to each step, and where each project stands. It reads GitHub with a read-only App of its own, behind a password and HTTPS; until PANEL_PASSWORD is set it shows only what to set, and the clock does not change.

## v1.13.3 (2026-12-30)
The runner now hears a stop: a job in progress is cancelled and reported to GitHub at once instead of being cut off without a word, and a runner that GitHub shows offline for more than five minutes without a job is restarted. Docker's log no longer copies the runner's diagnostic log, which quotes the jobs; its last lines are printed only when a runner ends without any job, to say why.

## v1.13.2 (2026-12-30)
Clock: it now fails when an account that had scheduled workflows shows none any more, reports as not covered every schedule not written in the documented block form (inline ones included), and only counts `schedule` and `workflow_dispatch` runs on the default branch. An App left without its repositories kept every check green, a schedule written over several lines was ignored, and the run of a pull request made the clock skip a slot.

## v1.13.1 (2026-12-29)
The backup image's Python file is now compiled with hashes by uv from a short source list, so that Renovate keeps following it. No version changes.

## v1.13.0 (2026-12-29)
Builder: the DNS servers of the virtual machines are a stack variable, `BUILDER_NAME_SERVERS`, checked at every start; nothing to set by default. They were written in the image, so changing them took a new version.
The egress proxy also refuses the public addresses that lead back to the local network, and the runners check it before they register. It asks two public services (Cloudflare, Amazon) for the connection's own address and does not start without it; a service of yours called by its public name is refused too.

## v1.12.1 (2026-12-29)
The builder's machine asks Cloudflare and Google for names, no longer Quad9, which has refused every name from France since November 2026, and leaves out at each start any DNS server that does not answer. A refusal was taken for an answer, so in France image builds failed at random and a machine could stay five minutes without reaching GitHub.

## v1.12.0 (2026-12-28)
The builder's machines can push an image exactly as another job built it: skopeo joins their tools. A private repository can then build and publish its images there, the build in a first machine without any write right, the push in a second one that runs none of its code.

## v1.11.0 (2026-12-28)
New builder stack: a job that asks for the label `docker-vm` runs in a virtual machine of its own, with its own Docker, started by a container without privilege on the self-hosted host and thrown away when the job ends. Until now the jobs that need Docker could only run on GitHub-hosted runners, because giving them the host's Docker would have given them the host; the runners, clock and backup stacks do not change.

## v1.10.1 (2026-12-26)
The backup image now installs github-backup 0.69.2, which downloads each release file under a temporary name. A pass stopped half-way through a file no longer makes the next pass fail on the partial file left behind.

## v1.10.0 (2026-12-25)
The runner reads the expiration date of its own token from GitHub at every start, prints it (a warning in the last 30 days) and adds it to its labels as pat-expires-YYYY-MM-DD. A monitor can then warn before the token expires without holding it; a date that cannot be read never prevents a start.

## v1.9.2 (2026-12-24)
The monthly restore test of the backup now reports a repository missing from the restored copy even when it has no branch but has tags, issues, pull requests or releases. It was only reported through its missing settings file, when the pass had written one.

## v1.9.1 (2026-12-23)
The clock's main check fails only after 30 minutes of failed rounds in a row; in Healthchecks, set it to a period of 5 minutes and a grace time of 30 minutes, otherwise a short GitHub outage still sends an alert and its recovery.
New attachments missed two nights in a row are now both e-mailed: the night after an alert always reports a success, and what was new that night is named by the next alert.

## v1.9.0 (2026-12-23)
The backup also copies each repository's settings and rulesets, and the organization's rulesets with the repositories they apply to, in files the restore test and tools/backup-check.py verify. After the loss of an organization, its rules can be set up again from the copy, and the GitHub App needs no new permission.

## v1.8.1 (2026-12-23)
The runner image moves to the official runner 2.339.1 and the system libraries of Playwright 1.66.1, and the clock and backup images to the rebuilt Node 24 Alpine base. GitHub requires a self-hosted runner to stay recent to receive jobs, and the bases keep their publisher's fixes.

## v1.8.0 (2026-12-18)
The runner image ships Xvnc (tigervnc-standalone-server), a virtual screen served over VNC. Checks can drive a browser behind a noVNC page, which the job brings itself.

## v1.7.1 (2026-12-15)
The clock no longer reports as not covered a workflow whose file is not on the default branch (known to GitHub from another branch or a pull request), which GitHub never schedules, and it sees the App's installation at the next round instead of up to 15 minutes later. A false alert of the uncovered check, and a wait after the App's creation, are gone.

## v1.7.0 (2026-12-15)
The restore test compares a restored copy with what the pass that made it checked it against (checked.json, written in the copy), no longer with GitHub as it is later, where a pull request merged during the first real pass read as a loss; a failed restore test runs again after the next night's pass. The status page names each repository with its GitHub link, which short hashes alone did not let one read.

## v1.6.0 (2026-12-15)
The backup stack reads its schedule in a time zone, TZ (a name such as Europe/Paris; UTC by default): BACKUP_TIME and BACKUP_RESTORE_DAY follow that clock, summer time included. A NAS's own backup tasks are set in local time, so both now read on one clock, and a time skipped in spring or met twice in autumn still gives one pass a day.

## v1.5.2 (2026-12-15)
When the backup cannot write its host folder, the log, the status page and the night's failure now advise write access for the container's user itself (on a NAS, a read and write entry for that user in the folder's permissions) instead of running as the folder's owner. On a NAS, rights are access lists: owning the folder grants nothing, and a right the user holds through a NAS group such as administrators does not reach the container, whose only group is BACKUP_GID.

## v1.5.1 (2026-12-15)
The backup stack starts on a NAS whose kernel lacks CFS bandwidth control, such as Synology's: its hard CPU cap (cpus) gives way to a relative weight (cpu_shares 512). Docker refused to create the container there ("NanoCPUs can not be set"), and under load a weight still gives a container at the default weight twice the backup's share.

## v1.5.0 (2026-12-15)
A third Dockhand stack, backup, copies every night in full every repository a read-only GitHub App sees in the organization (git mirror, wiki, issues, pull requests with reviews, releases with files, discussions) and checks the copy against GitHub. The copy goes off the host through the host's own backup software or encrypted to a restic repository, is read back once a month, and every step is signalled to Healthchecks.io.

## v1.4.1 (2026-12-11)
The clock's compose file is valid YAML again: the help message of its required organization setting is now quoted, so Docker Compose and Dockhand can load the stack. A test and a CI step that loads the file with Docker Compose now catch this before a release.

## v1.4.0 (2026-12-11)
New clock image (runner-ci-clock) and a second Dockhand stack, clock/docker-compose.yml, that starts by workflow_dispatch the scheduled workflows GitHub's scheduler drops, for every repository an organization GitHub App can see: no personal token, no list to maintain, creation of the App in two clicks, optional Healthchecks.io monitoring. The runners' stack at the root is unchanged; the release now attaches the clock's compose and env example too, and the deploy branch carries them in clock/.

## v1.3.7 (2026-12-10)
The tag and the immutable GitHub release are now made by the organization's shared version workflow, with the compose and env.example pinned by version and digest attached as before; the version number is written only by changie, and the sources tag both images `unreleased`. Both images are rebuilt with the day's packages; their contents are unchanged.

## v1.3.6 (2026-12-10)
The CI now publishes from jobs that hold no right: they build, test, scan and export both images with SBOM and provenance, and render the release files; the jobs that push to GHCR, create the release and write the `deploy` branch only push those files, never running a script of the repository. Both images are rebuilt with the day's packages; their contents are unchanged.

## v1.3.5 (2026-12-08)
The runner image ships Chromium instead of Google Chrome, whose terms allow no redistribution in a public image: Chromium comes from Linux Mint 22.3's archive (built on Ubuntu 24.04, which has it as a snap only), checked against Mint's key, pinned to that one package, with its third-party notices. The image sets `CHROME` to it and passes it to the jobs, and the CI checks it measures text as Chrome does on GitHub's runners.

## v1.3.4 (2026-12-08)
The runner image installs the system libraries of WebKit and Chromium with Playwright 1.65.2 instead of 1.65.1, a release that updates bundled dependencies that had security advisories; the list of system libraries is unchanged. Playwright itself is not kept in the image, and nothing else in the stack changes.

## v1.3.3 (2026-12-05)
Runners left offline on GitHub after a redeployment are now deleted by the running containers, which check every 2 minutes and delete the stack's offline, idle runners already seen at their previous check: the single check at start missed runners stopped at the same moment, still shown online for a while. A runner registering at that moment is offline for a few seconds only and is never deleted, nor is a container's own runner.

## v1.3.2 (2026-12-05)
The CI reuses unchanged image layers built earlier the same day from a build cache that pull requests cannot write, and rebuilds the whole image every day so packages stay current; additions for served repositories go in a small late layer, so a release built the same day as the previous one makes a host download only what changed. Runners left offline on GitHub by a stopped container are deleted at the next start, stopping leaves 30 s to unregister and logs the result, and the guide sets Dockhand's sync every 5 minutes instead of 15.

## v1.3.1 (2026-12-05)
The runner image now has DejaVu fonts, so CSS `monospace` in Chrome resolves to a Latin fixed-width font (it fell back to a half-width CJK font) and text measured by a job's rendering checks matches GitHub's runners; the image test checks it. The guide gives fixed parts of log lines to search for, and messages and comments refer to the stack's variables instead of a `.env` file.

## v1.3.0 (2026-12-04)
Organization mode: one token and one runner set serve every private repository of an organization whose runner group refuses public repositories (checked at every start), and runners register just in time, for one job each, without self-update: past GitHub's end-of-life date for their version, they no longer register. A hook in the image refuses forks, public repositories and actors outside `ALLOWED_ACTORS` before every job, and a job running longer than `JOB_TIMEOUT_MINUTES` (6 h by default) is stopped.

## v1.2.0 (2026-12-04)
Runners without swap and with rotated logs, so neither a job nor the runner's verbose log reaches the host's disk, and only bundled Node 24 or newer (Node 20 is gone from GitHub's runners), which lightens each job's start by a third; the proxy now stops in one second. The network test also proves that a public name pointing to a private address is refused and that jobs cannot resolve names without the proxy.

## v1.1.0 (2026-12-04)
Lighter, tighter runner image: official runner files on the plain .NET base, without the unused Docker engine, the sudo rule, Node headers, Alpine builds or bundled npm, in one apt layer; the proxy only tunnels to port 443 and Trivy leaves out the kernel headers. The CI now writes the pinned compose of each release on the deploy branch, which a Dockhand Git stack follows: the stack updates itself, nothing to paste, with 4 GB of work folder and 7 GB of memory per runner by default.

## v1.0.0 (2026-12-04)
Self-hosted GitHub Actions runner stack published as ready-made images (runner and egress proxy) on GHCR with SBOM and provenance, plus a Compose file that pins each image by version and digest. One ephemeral runner per served private repository, on an internal Docker network whose only way out is a proxy that refuses private addresses; the runner refuses to register on a public repository.
