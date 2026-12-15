#!/bin/sh
# `git` for github-backup (first in its PATH): runs the real git, and when a fetch, a clone or an LFS fetch fails, writes one
# line "<command> <exit code> <folder>" to $BACKUP_GIT_FAILURES, which the pass reads. github-backup ignores these exit codes,
# so a wiki or LFS objects not fetched would go unseen. Never an argument: a remote URL holds the installation token.
# An LFS fetch whose only errors are objects the server answers 404 for (deleted on GitHub, or never pushed: no gesture brings
# them back) is written "lfs-missing <exit code> <folder> <count>" instead: the pass counts them, it does not fail on them.
# Any other line than these and git-lfs's progress lines (batch refused, network, another object error, a format not known)
# keeps "lfs-fetch": a failure, never a silent count.
OBJECT_404='^\[[0-9a-f]{64}\] .*: \[404\] '
KNOWN="$OBJECT_404|^error: failed to fetch some objects from |^(fetch: )?[0-9]+ objects? found|^(fetch: )?Fetching |^Downloading LFS objects|^\$"
if [ "$1" = lfs ] && [ "$2" = fetch ] && [ -n "$BACKUP_GIT_FAILURES" ]; then
  if ! err=$(mktemp); then printf 'lfs-fetch 1 %s\n' "$(basename "$PWD")" >> "$BACKUP_GIT_FAILURES"; exit 1; fi
  /usr/bin/git "$@" 2>"$err"
  rc=$?
  cat "$err" >&2
  if [ "$rc" -ne 0 ]; then
    missing=$(grep -cE "$OBJECT_404" "$err")
    other=$(grep -vE "$KNOWN" "$err" | grep -c .)
    if [ "$missing" -gt 0 ] && [ "$other" -eq 0 ]; then
      printf 'lfs-missing %s %s %s\n' "$rc" "$(basename "$PWD")" "$missing" >> "$BACKUP_GIT_FAILURES"
    else
      printf 'lfs-fetch %s %s\n' "$rc" "$(basename "$PWD")" >> "$BACKUP_GIT_FAILURES"
    fi
  fi
  rm -f "$err"
  exit "$rc"
fi
/usr/bin/git "$@"
rc=$?
if [ "$rc" -ne 0 ] && [ -n "$BACKUP_GIT_FAILURES" ]; then
  case "$1" in
    fetch) printf 'fetch %s %s\n' "$rc" "$(basename "$PWD")" >> "$BACKUP_GIT_FAILURES" ;;
    clone) for last in "$@"; do :; done; printf 'clone %s %s\n' "$rc" "$(basename "$last")" >> "$BACKUP_GIT_FAILURES" ;;
  esac
fi
exit "$rc"
