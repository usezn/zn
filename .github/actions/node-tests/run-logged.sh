#!/usr/bin/env bash
# Runs one command of the node-tests composite action (see action.yml).
# Usage: run-logged.sh <title> <command> [arguments...]
# Opens a log group named after the step. When the command fails, prints an
# error annotation that names the command and its exit code, so the failing
# command shows in the job summary instead of a bare "exit code 1".
# When RUN_LOGGED_TEE is set, the command output is also written to that file.
set -euo pipefail

title="$1"
shift

printf '::group::%s\n' "$title"
rc=0
if [ -n "${RUN_LOGGED_TEE:-}" ]; then
  "$@" 2>&1 | tee "$RUN_LOGGED_TEE" || rc=$?
else
  "$@" || rc=$?
fi
echo '::endgroup::'

if [ "$rc" -ne 0 ]; then
  printf '::error title=%s::%s failed with exit %s\n' "$title" "$*" "$rc"
  exit "$rc"
fi
