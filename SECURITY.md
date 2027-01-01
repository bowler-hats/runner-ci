# Security

To report a vulnerability, use the repository's **Security** tab, then **Report a vulnerability** (private report). Do not report it publicly in an issue.

In scope:

- the published images: `ghcr.io/bowler-hats/runner-ci`, `ghcr.io/bowler-hats/runner-ci-egress`, `ghcr.io/bowler-hats/runner-ci-clock`, `ghcr.io/bowler-hats/runner-ci-backup`, `ghcr.io/bowler-hats/runner-ci-builder`;
- the compose files: runners, clock, backup and builder;
- the publishing CI.

The clock holds the private key of a GitHub App, which has read access to the code of the repositories where it is installed and write access to their workflow runs. What a leaked key allows, and how to revoke it: GUIDE.md, section 8.

So these flaws of the clock are in scope too:

- one that exposes that key;
- one that lets a request to the clock's page do more than show its status (counts and account names: never a repository or workflow name).
