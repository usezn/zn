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
# A YAML block scalar ends with a newline, so PATTERNS usually ends with an empty line. An empty pattern
# matches every path, so blank lines are dropped here. With no real pattern left, run the checks.
pats="$(printf '%s\n' "$PATTERNS" | grep -v -E '^[[:space:]]*$')"
if [ -z "$pats" ]; then echo "no non-empty pattern in PATTERNS: running the checks"; out true; fi
[[ "${BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || out true

git fetch --no-tags --depth=1 origin "$BASE_SHA" >/dev/null 2>&1 || out true

# -z: git prints every path as it is, NUL-terminated. Without it, git quotes paths with non-ASCII bytes,
# tabs or newlines (plugins/é.md comes out as "plugins/\303\251.md") and the patterns would miss them.
# Each path is matched on its own, as one record, so a newline in a name cannot split it.
# --no-renames: a file moved out of a watched path counts for both paths.
seen=false
while IFS= read -r -d '' path; do
  seen=true
  grep -z -E -q -f <(printf '%s\n' "$pats") <(printf '%s' "$path")
  case $? in
    0) echo "needs the checks: $path"; out true ;;
    1) ;;
    *) out true ;;
  esac
done < <(git diff --no-renames -z --name-only "$BASE_SHA" HEAD 2>/dev/null)
$seen || out true
out false
