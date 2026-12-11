# Clock of the runner-ci stack: launches the scheduled workflows that GitHub's own scheduler dropped (GUIDE.md, section
# "Clock"). Node only, no npm dependency: nothing to install. Base: version and digest bumped together by Renovate.
FROM node:24.24.0-alpine3.25@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
# State folder: a named volume mounted here takes this owner on first use.
RUN mkdir /data && chown node:node /data
COPY *.mjs /app/
LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Clock of the runner-ci stack: dispatches the scheduled workflows GitHub did not start" \
      org.opencontainers.image.licenses="MIT"
USER node
WORKDIR /data
ENV NODE_ENV=production
ENTRYPOINT ["node", "/app/main.mjs"]
