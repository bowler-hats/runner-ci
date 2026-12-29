# Egress proxy of the runners: squid, configuration baked into the image (compose does not place a configs.content file
# in a read-only container, tested on 2026-11-30). Base: version and digest bumped together by Renovate.
FROM ubuntu/squid:7.2-26.04_stable@sha256:51e524f1b8c72b5ce15c288ba0b1618771cee09dc1a317b0dd7d81dc4f441312
COPY squid.conf /etc/squid/egress.conf
COPY egress.pl /usr/local/lib/egress.pl
LABEL org.opencontainers.image.source="https://github.com/bowler-hats/runner-ci" \
      org.opencontainers.image.description="Egress proxy of the runners (runner-ci): public Internet only" \
      org.opencontainers.image.licenses="NOASSERTION"
# perl and openssl come with the base image, which has neither curl nor a full shell.
ENTRYPOINT ["/usr/bin/perl", "/usr/local/lib/egress.pl"]
