# runner-ci 1.5.2, as deployed

Written by the CI of this repository after each release. Three Dockhand stacks follow this branch (GUIDE.md): the runners, at the
root (`docker-compose.yml` pins both images by version and digest, `.env` holds every variable at its recommended value, no
secret: PAT_1 empty), the clock, in `clock/`, and the backup, in `backup/` (same layout: `clock/docker-compose.yml` and `clock/.env`, `backup/docker-compose.yml` and `backup/.env`). Never edited by hand.
