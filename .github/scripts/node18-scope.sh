#!/usr/bin/env bash
# Decides whether the Node.js 18.x tests (job test-node-18 in ci.yml) run for a pull request into next.
# Prints "run=true" or "run=false" to $GITHUB_OUTPUT (and to the log).
#
# True only when ci-scope.sh says the JavaScript checks are needed and a changed file is under packages/zn-gate/.
# Every other pull request into next skips the job (the required check then passes as skipped), as before.
# Any error while listing the files means true: when in doubt, run the tests.
set -uo pipefail

out() { echo "run=$1"; [ -n "${GITHUB_OUTPUT:-}" ] && echo "run=$1" >> "$GITHUB_OUTPUT"; exit 0; }

[[ "${BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || out true

# ci-scope.sh fetches the base commit (needed by the diff below) and prints its own decision. It must not write
# to this job's output file, so GITHUB_OUTPUT is blanked for that call.
scope="$(GITHUB_OUTPUT= EVENT_NAME=pull_request FULL=false BASE_SHA="$BASE_SHA" bash .github/scripts/ci-scope.sh)" || out true
printf '%s\n' "$scope"
if printf '%s\n' "$scope" | grep -qx 'run=false'; then out false; fi

files="$(git diff --no-renames --name-only "$BASE_SHA" HEAD 2>/dev/null)" || out true
if printf '%s\n' "$files" | grep -q '^packages/zn-gate/'; then
  echo "needs the Node.js 18.x tests: packages/zn-gate changed"
  out true
fi
out false
