# Security

To report a vulnerability, use the repository's **Security** tab, then **Report a vulnerability** (private report). Do not report it publicly in an issue.

Scope: the published images (`ghcr.io/bowler-hats/runner-ci`, `ghcr.io/bowler-hats/runner-ci-egress`, `ghcr.io/bowler-hats/runner-ci-clock`, `ghcr.io/bowler-hats/runner-ci-backup`, `ghcr.io/bowler-hats/runner-ci-builder`), the compose files (runners, clock, backup and builder) and the publishing CI. The clock holds the private key of a GitHub App (read access to the code of the repositories where it is installed, write access to their workflow runs; GUIDE.md, section 8 says what a leaked key allows and how to revoke it): a flaw that exposes that key, or lets a request to the clock's page do more than show its status (counts and account names: never a repository or workflow name), is in scope.
