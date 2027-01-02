# Clock of the runner-ci stack: launches the scheduled workflows that GitHub's own scheduler dropped (GUIDE.md, section
# "Clock"). Node only, no npm dependency: nothing to install. Base: version and digest bumped together by Renovate.
FROM node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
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
