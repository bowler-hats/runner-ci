# runner-ci 1.4.1, as deployed

Written by the CI of this repository after each release. Two Dockhand stacks follow this branch (GUIDE.md): the runners, at the
root (`docker-compose.yml` pins both images by version and digest, `.env` holds every variable at its recommended value, no
secret: PAT_1 empty), and the clock, in `clock/` (same layout: `clock/docker-compose.yml`, `clock/.env`). Never edited by hand.
