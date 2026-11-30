#!/usr/bin/env bash
# Decides which CodeQL languages this run analyses (the matrix of job "analyze" in codeql.yml).
# Prints "languages=<JSON array>" to $GITHUB_OUTPUT (and to the log).
#
# Outside pull requests (pushes, schedule, manual runs) all four languages are analysed. On a pull request, the
# rust language is left out unless a changed file is one the Rust analysis reads: any *.rs file, a Cargo.toml or
# Cargo.lock, .cargo/ config, rust-toolchain files, the tools/hook-launcher and tools/paste-shim crates, and this
# workflow and script. Any error while listing the files means all four: when in doubt, analyse them.
set -uo pipefail

ALL='["actions","javascript-typescript","python","rust"]'
NO_RUST='["actions","javascript-typescript","python"]'

out() {
  echo "languages=$1"
  [ -n "${GITHUB_OUTPUT:-}" ] && echo "languages=$1" >> "$GITHUB_OUTPUT"
  exit 0
}

[ "${EVENT_NAME:-}" = "pull_request" ] || out "$ALL"
[[ "${BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || out "$ALL"

git fetch --no-tags --depth=1 origin "$BASE_SHA" >/dev/null 2>&1 || out "$ALL"
# --no-renames: a file moved out of the Rust tree counts for both paths.
files="$(git diff --no-renames --name-only "$BASE_SHA" HEAD 2>/dev/null)" || out "$ALL"
[ -n "$files" ] || out "$ALL"

needed=false
while IFS= read -r f; do
  case "$f" in
    *.rs|*Cargo.toml|*Cargo.lock|.cargo/*|rust-toolchain*|tools/hook-launcher/*|tools/paste-shim/*|.github/workflows/codeql.yml|.github/scripts/codeql-rust-scope.sh)
      needed=true; echo "needs the Rust analysis: $f"; break ;;
  esac
done <<< "$files"

if [ "$needed" = true ]; then out "$ALL"; fi
out "$NO_RUST"
