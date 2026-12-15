# Backup of the runner-ci stack: a nightly full copy of every repository a read-only GitHub App sees, checked, then pushed
# encrypted to a restic repository (GUIDE.md, section "Backup"). Build context: images/ (the clock's modules are reused).
# Base: the clock's, version and digest bumped together by Renovate.
FROM node:24.24.0-alpine3.25@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
# Tools: git and git-lfs for the mirrors, openssl (github-backup signs the App's JWT with it), Python for github-backup.
RUN apk add --no-cache git git-lfs openssl python3
# github-backup: pinned with its hash in requirements.txt, in a virtual environment of its own (pip is removed once done).
COPY backup/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/gb \
 && /opt/gb/bin/pip install --no-cache-dir --disable-pip-version-check --require-hashes --only-binary :all: -r /tmp/requirements.txt \
 && rm -rf /tmp/requirements.txt /opt/gb/lib/python3*/site-packages/pip*
# restic: the release binary, checked against the SHA256SUMS of the release. Renovate bumps the version.
# renovate: datasource=github-releases depName=restic/restic
ARG RESTIC_VERSION=0.20.0
RUN cd /tmp \
 && wget -q "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_amd64.bz2" "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/SHA256SUMS" \
 && grep " restic_${RESTIC_VERSION}_linux_amd64.bz2\$" SHA256SUMS > restic.sha256 \
 && sha256sum -c restic.sha256 \
 && bunzip2 "restic_${RESTIC_VERSION}_linux_amd64.bz2" \
 && install -m 0755 "restic_${RESTIC_VERSION}_linux_amd64" /usr/local/bin/restic \
 && rm -f restic* SHA256SUMS
# State folder (the App's key, state, restic cache) and dump folder: volumes mounted here keep this mode on first use, so that the
# container works under any user id (BACKUP_UID), one given write access to a host folder for instance.
RUN mkdir /data /dump && chmod 1777 /data /dump
# Same layout as the repository (the backup's modules import the clock's by `../clock/`).
COPY clock/github.mjs clock/redact.mjs clock/healthchecks.mjs clock/app.mjs clock/server.mjs /app/clock/
COPY backup/*.mjs /app/backup/
# The git that github-backup runs: records the fetches that fail (mirror.mjs, backupRun).
COPY --chmod=0755 backup/git-shim.sh /app/backup/bin/git
LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Backup of the runner-ci stack: nightly encrypted copy of every repository of an organization, with a monthly restore test" \
      org.opencontainers.image.licenses="MIT"
USER node
WORKDIR /data
ENV NODE_ENV=production HOME=/data
ENTRYPOINT ["node", "/app/backup/entry.mjs"]
CMD ["serve"]
