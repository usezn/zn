#!/usr/bin/env bash
# Decides whether a path-specific workflow has anything to check in this change.
# Prints "run=true" or "run=false" to $GITHUB_OUTPUT (and to the log).
#
# A workflow that gives a required check cannot use a workflow-level paths filter: a workflow that never
# starts leaves its checks pending. So the workflow always starts, and this script tells its heavy jobs
# whether to run.
#
#   EVENT_NAME   github.event_name
#   BASE_SHA     the pull request base, or the merge group base
#   PATTERNS     extended regular expressions, one per line; a changed path that matches any of them means true
#
# Always true outside pull requests and merge groups (pushes, tags, schedule, manual runs). Any error while
# listing the files means true: when in doubt, run the checks.
set -uo pipefail

out() { echo "run=$1"; [ -n "${GITHUB_OUTPUT:-}" ] && echo "run=$1" >> "$GITHUB_OUTPUT"; exit 0; }

case "${EVENT_NAME:-}" in pull_request|merge_group) ;; *) out true ;; esac
[ -n "${PATTERNS:-}" ] || out true
[[ "${BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || out true

git fetch --no-tags --depth=1 origin "$BASE_SHA" >/dev/null 2>&1 || out true
# --no-renames: a file moved out of a watched path counts for both paths.
files="$(git diff --no-renames --name-only "$BASE_SHA" HEAD 2>/dev/null)" || out true
[ -n "$files" ] || out true

hit="$(printf '%s\n' "$files" | grep -E -m1 -f <(printf '%s\n' "$PATTERNS") 2>/dev/null)"
case $? in
  0) echo "needs the checks: $hit"; out true ;;
  1) out false ;;
  *) out true ;;
esac
