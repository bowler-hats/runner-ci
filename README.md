# runner-ci 1.15.0, as deployed

Written by the CI of this repository after each release. Four Dockhand stacks follow this branch (GUIDE.md): the runners, at the
root (`docker-compose.yml` pins both images by version and digest, `.env.example` holds every variable at its recommended
value, no secret: PAT_1 empty), the clock, in `clock/`, the backup, in `backup/`, and the builder, in `builder/` (same layout: `clock/docker-compose.yml`
and `clock/.env.example`, and so on). Each stack names its `.env.example` as
its Additional env file in Dockhand; its own values and secrets stay in Dockhand. An image whose files did not change stays
pinned at the version it comes from. Never edited by hand.
