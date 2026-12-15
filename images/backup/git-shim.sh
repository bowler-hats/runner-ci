#!/bin/sh
# `git` for github-backup (first in its PATH): runs the real git, and when a fetch, a clone or an LFS fetch fails, writes one
# line "<command> <exit code> <folder>" to $BACKUP_GIT_FAILURES, which the pass reads. github-backup ignores these exit codes,
# so a wiki or LFS objects not fetched would go unseen. Never an argument: a remote URL holds the installation token.
/usr/bin/git "$@"
rc=$?
if [ "$rc" -ne 0 ] && [ -n "$BACKUP_GIT_FAILURES" ]; then
  case "$1" in
    fetch) printf 'fetch %s %s\n' "$rc" "$(basename "$PWD")" >> "$BACKUP_GIT_FAILURES" ;;
    clone) for last in "$@"; do :; done; printf 'clone %s %s\n' "$rc" "$(basename "$last")" >> "$BACKUP_GIT_FAILURES" ;;
    lfs) [ "$2" = fetch ] && printf 'lfs-fetch %s %s\n' "$rc" "$(basename "$PWD")" >> "$BACKUP_GIT_FAILURES" ;;
  esac
fi
exit "$rc"
