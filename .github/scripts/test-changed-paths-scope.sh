#!/usr/bin/env bash
# Tests .github/scripts/changed-paths-scope.sh against throwaway git repositories, including file names that
# git quotes unless it prints them raw (non-ASCII bytes, tabs, newlines).
# Run from anywhere inside the repository: bash .github/scripts/test-changed-paths-scope.sh
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
script="$root/.github/scripts/changed-paths-scope.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/changed-paths-scope-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
fails=0
n=0

# scope <true|false> <label> <patterns, one per line> <file>...
# Commits a base file, then adds each file in a second commit and runs the script as a pull request would.
scope() {
  local expected="$1" label="$2" patterns="$3"; shift 3
  n=$((n + 1))
  local repo="$work/r$n" f base got
  git init -q "$repo"
  (
    cd "$repo"
    git config user.email t@example.invalid; git config user.name t
    git remote add origin "$repo"
    echo base > base.txt
    git add -A; git commit -q -m base
    base="$(git rev-parse HEAD)"
    for f in "$@"; do mkdir -p "$(dirname "$f")"; echo changed > "$f"; done
    git add -A; git commit -q -m change
    got="$(EVENT_NAME=pull_request BASE_SHA="$base" PATTERNS="$patterns" bash "$script" | grep -E '^run=')"
    if [ "$got" = "run=$expected" ]; then echo "ok   $label"; else echo "FAIL $label: expected run=$expected, got $got"; exit 1; fi
  ) || fails=$((fails + 1))
}

scope true  "plain ASCII path under a watched directory" '^plugins/' plugins/a.md
scope true  "non-ASCII file name under a watched directory" '^plugins/' 'plugins/é.md'
scope true  "tab in a file name under a watched directory" '^plugins/' "$(printf 'plugins/a\tb.md')"
scope true  "newline in a file name under a watched directory" '^plugins/' "$(printf 'plugins/a\nb.md')"
scope true  "non-ASCII fuzz path with several patterns" "$(printf '^docs/\n^fuzz/')" 'fuzz/ü.rs'
scope true  "non-ASCII path mixed with an unwatched file" '^plugins/' docs/a.md 'plugins/é.md'
scope false "ASCII path outside the watched directories" '^plugins/' docs/a.md
scope false "non-ASCII path outside the watched directories" '^plugins/' 'docs/é.md'
scope false "newline in a name outside the watched directories" '^plugins/' "$(printf 'docs/a\nplugins/b.md')"

# PATTERNS exactly as a workflow passes it from a YAML literal block: with the trailing newline kept
# (command substitution would strip it).
IFS= read -r -d '' block <<'EOF' || true
^plugins/
^fuzz/
EOF
scope false "trailing newline in PATTERNS, unwatched file" "$block" docs/a.md
scope true  "trailing newline in PATTERNS, watched file" "$block" fuzz/a.rs
IFS= read -r -d '' blank <<'EOF' || true


EOF
scope true  "all-blank PATTERNS runs the checks" "$blank" docs/a.md
scope true  "blank line between patterns still matches" "$(printf '^plugins/\n\n^fuzz/\n')" fuzz/a.rs
scope false "blank line between patterns, unwatched file" "$(printf '^plugins/\n \n^fuzz/\n')" docs/a.md

if [ "$fails" -ne 0 ]; then echo "$fails test(s) failed"; exit 1; fi
echo "all changed-paths-scope tests passed"
