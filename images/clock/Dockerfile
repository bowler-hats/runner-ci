# Clock of the runner-ci stack: launches the scheduled workflows that GitHub's own scheduler dropped (GUIDE.md, section
# "Clock"). Node only, no npm dependency: nothing to install. Base: version and digest bumped together by Renovate.
FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
# State folder: a named volume mounted here takes this owner on first use.
RUN mkdir /data && chown node:node /data
COPY *.mjs /app/
# The panel (GUIDE.md, section "Panel"): the second service of the same stack, on the clock's own GitHub client.
COPY panel/ /app/panel/
LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Clock of the runner-ci stack: dispatches the scheduled workflows GitHub did not start; and its panel, a read-only live board" \
      org.opencontainers.image.licenses="MIT"
USER node
WORKDIR /data
ENV NODE_ENV=production
ENTRYPOINT ["node", "/app/main.mjs"]
