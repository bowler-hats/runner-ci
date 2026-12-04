# Changelog

# v1.x — Self-hosted GitHub Actions runner stack, published as ready-made images pinned by version and digest.

## v1.0.0 (2026-12-04)

Self-hosted GitHub Actions runner stack published as ready-made images (runner and egress proxy) on GHCR with SBOM and provenance, plus a Compose file that pins each image by version and digest. One ephemeral runner per served private repository, on an internal Docker network whose only way out is a proxy that refuses private addresses; the runner refuses to register on a public repository.
