#!/usr/bin/env bash
# Decides whether the Rust gateway checks (fmt, clippy, build, test) need to run for this change.
# Prints "rust=true" or "rust=false" to $GITHUB_OUTPUT (and to the log).
#
# Always true outside pull requests: pushes, tags, schedule, manual runs and the merge queue. The merge queue
# runs the checks in full on every group, whatever it changed, so a file missing from the list below can
# never reach next untested. For a pull request (compared with its base commit), true when any changed file
# matches a pattern in rust-scope-paths.txt (next to this script): what cargo reads, this workflow and script,
# and the files from the Node.js and Python packages that Rust tests read (rules.js, rules.py and their shared
# fixtures). test-ci-scope.sh fails when a file the Rust code reads is missing from that list.
# Any error while listing the files or reading the list means true: when in doubt, run the checks.
set -uo pipefail

out() { echo "rust=$1"; [ -n "${GITHUB_OUTPUT:-}" ] && echo "rust=$1" >> "$GITHUB_OUTPUT"; exit 0; }

case "${EVENT_NAME:-}" in pull_request) ;; *) out true ;; esac
[[ "${BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || out true

list="$(dirname "${BASH_SOURCE[0]}")/rust-scope-paths.txt"
patterns=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in ''|'#'*) continue ;; esac
  patterns+=("$line")
done < "$list" || out true
[ "${#patterns[@]}" -gt 0 ] || out true

git fetch --no-tags --depth=1 origin "$BASE_SHA" >/dev/null 2>&1 || out true
# --no-renames: a file moved out of the Rust tree counts for both paths.
files="$(git diff --no-renames --name-only "$BASE_SHA" HEAD 2>/dev/null)" || out true
[ -n "$files" ] || out true

while IFS= read -r f; do
  for p in "${patterns[@]}"; do
    # Unquoted on purpose: the right side of == is a pattern.
    # shellcheck disable=SC2053
    if [[ "$f" == $p ]]; then echo "needs the Rust checks: $f"; out true; fi
  done
done <<< "$files"
out false
