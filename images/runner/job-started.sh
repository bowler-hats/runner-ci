#!/usr/bin/env bash
# Job-started hook of the runner (ACTIONS_RUNNER_HOOK_JOB_STARTED, set by the entrypoint): runs before every job, as the
# runner user, with the job's GITHUB_* variables; a non-zero exit fails the job before its first step. It lives in the
# image, so a workflow cannot change it. Refused: a public repository, a pull request (or a run triggered by one) coming
# from another repository, such as a fork, and, when ALLOWED_ACTORS is set (comma-separated logins), any other actor.
set -uo pipefail
refuse() { echo "::error title=runner-ci::job refused by the runner: $*"; exit 1; }
event=${GITHUB_EVENT_PATH:-}
[ -r "$event" ] || refuse "event payload unreadable (GITHUB_EVENT_PATH)"
field() { jq -r "$1 // empty" "$event" 2>/dev/null; }

repo=$(field '.repository.full_name')
# (jq's // treats false as missing: the visibility is compared explicitly.)
jq -e '.repository.private == false' "$event" >/dev/null 2>&1 && refuse "public repository ${repo:-?}"
# Pull request events: the head repository must be the repository itself (a deleted fork leaves it empty: refused too).
if jq -e '.pull_request' "$event" >/dev/null 2>&1; then
  head=$(field '.pull_request.head.repo.full_name')
  [ -n "$head" ] && [ "$head" = "$(field '.pull_request.base.repo.full_name')" ] || refuse "pull request from another repository (${head:-deleted fork})"
fi
# workflow_run: the triggering run must come from the repository itself.
if jq -e '.workflow_run' "$event" >/dev/null 2>&1; then
  head=$(field '.workflow_run.head_repository.full_name')
  [ -n "$head" ] && [ "$head" = "$repo" ] || refuse "run triggered from another repository (${head:-unknown})"
fi
if [ -n "${ALLOWED_ACTORS:-}" ]; then
  for actor in "${GITHUB_ACTOR:-}" "${GITHUB_TRIGGERING_ACTOR:-${GITHUB_ACTOR:-}}"; do
    [[ ",${ALLOWED_ACTORS// /}," == *",$actor,"* ]] || refuse "actor \"${actor:-unknown}\" not in ALLOWED_ACTORS"
  done
fi
echo "runner-ci: job accepted (${GITHUB_EVENT_NAME:-event} by ${GITHUB_ACTOR:-?} on ${GITHUB_REPOSITORY:-$repo})"
