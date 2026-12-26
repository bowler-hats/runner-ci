# runner-ci 1.10.1, as deployed

Written by the CI of this repository after each release. Three Dockhand stacks follow this branch (GUIDE.md): the runners, at the
root (`docker-compose.yml` pins both images by version and digest, `.env.example` holds every variable at its recommended
value, no secret: PAT_1 empty), the clock, in `clock/`, and the backup, in `backup/` (same layout: `clock/docker-compose.yml`
and `clock/.env.example`, `backup/docker-compose.yml` and `backup/.env.example`). Each stack names its `.env.example` as
its Additional env file in Dockhand; its own values and secrets stay in Dockhand. Never edited by hand.
