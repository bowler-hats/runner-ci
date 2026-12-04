# runner-ci

**Public** repository: stack of a self-hosted GitHub Actions runner (images published on GHCR, compose file pinned by digest per release).

This repository is public: English only and no personal data (no names, no private repository names, no unrelated project names), including commit messages and pull request bodies. Handover notes in dev/ are in French, each starting with one English line.

- Handover: context in `dev/CONTEXTE.md` (its `Savoir` section first), the only backlog in `dev/AVANCEMENT.md`, checks configured in `passation.conf`. To resume: read those two files, then run `tools/passation.sh --strict` once the tools are installed (RC-5).
- Skills: `passation` (resume, close), `document-versionne` (version, CHANGELOG, repository settings), `docker-compose-security` (compose and `.env.example`).
- Rules: compose security conventions (hardened compose and `.env.example`, no command on the host, everything from Dockhand) and versioned-document conventions (version, CHANGELOG, repository settings).
- **Never a self-hosted runner on this repository** (`workflows` test in `tests/compose.test.mjs`); no served repository name or token in the repository (they go in the installation's `.env`).
- A pull request that changes `images/`, `docker-compose.yml` or `.env.example` bumps `VERSION`, the compose images to that version and the `## vX.Y.Z (date)` CHANGELOG section (two sentences, <= 550 characters); CI publishes on merge (`.github/workflows/ci.yml`, job `publish`). A Renovate pull request gets this commit before merging.
- Guide: `GUIDE.md` is the only source. Its generated blocks are rewritten by `node tools/guide.mjs` (checked by the tests); its prose is updated in the pull request that changes the stack. The web page is built from it by `tools/site.mjs` and published by the CI (job `site`).
- Verify: `npm ci --ignore-scripts` (marked, for the page tests), then `node --test 'tests/*.test.mjs'`, `zizmor --offline .github/workflows/`, `actionlint`; the Docker tests (`tests/network-test.sh`, `tests/token-test.sh`) run in CI.
- Merge: never automatic; workflows, permissions and settings are the maintainers' call.
