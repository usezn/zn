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

# --- Event, input and git failure modes: every one of them must end in run=true (run the checks). ---
mkrepo() {
  repo="$work/m$n"; git init -q "$repo"
  ( cd "$repo"; git config user.email t@example.invalid; git config user.name t
    git remote add origin "$repo"; echo base > base.txt; git add -A; git commit -q -m base
    mkdir -p docs; echo changed > docs/a.md; git add -A; git commit -q -m change )
}
# expect_run <label> <expected> <env assignments...>: runs the script inside $repo.
expect_run() {
  local label="$1" expected="$2" got; shift 2
  got="$(cd "$repo" && env "$@" bash "$script" 2>/dev/null | grep -E '^run=' || true)"
  if [ "$got" = "run=$expected" ]; then echo "ok   $label"; else echo "FAIL $label: expected run=$expected, got [$got]"; fails=$((fails + 1)); fi
}
n=100; mkrepo; base="$(git -C "$repo" rev-parse HEAD~1)"
expect_run "pull_request with an unwatched change is false"   false EVENT_NAME=pull_request BASE_SHA="$base" PATTERNS='^plugins/'
expect_run "merge_group is scoped like a pull request"        false EVENT_NAME=merge_group  BASE_SHA="$base" PATTERNS='^plugins/'
expect_run "push always runs"                                 true  EVENT_NAME=push         BASE_SHA="$base" PATTERNS='^plugins/'
expect_run "schedule always runs"                             true  EVENT_NAME=schedule     BASE_SHA="$base" PATTERNS='^plugins/'
expect_run "workflow_dispatch always runs"                    true  EVENT_NAME=workflow_dispatch BASE_SHA="$base" PATTERNS='^plugins/'
expect_run "unset event runs"                                 true  BASE_SHA="$base" PATTERNS='^plugins/'
expect_run "unset PATTERNS runs"                              true  EVENT_NAME=pull_request BASE_SHA="$base"
expect_run "empty PATTERNS runs"                              true  EVENT_NAME=pull_request BASE_SHA="$base" PATTERNS=
expect_run "unset BASE_SHA runs"                              true  EVENT_NAME=pull_request PATTERNS='^plugins/'
expect_run "short BASE_SHA runs"                              true  EVENT_NAME=pull_request BASE_SHA="${base:0:12}" PATTERNS='^plugins/'
expect_run "upper-case BASE_SHA runs"                         true  EVENT_NAME=pull_request BASE_SHA="$(printf '%s' "$base" | tr a-f A-F)" PATTERNS='^plugins/'
expect_run "BASE_SHA with trailing text runs"                 true  EVENT_NAME=pull_request BASE_SHA="$base;echo" PATTERNS='^plugins/'
expect_run "a base commit that does not exist runs"           true  EVENT_NAME=pull_request BASE_SHA=0123456789abcdef0123456789abcdef01234567 PATTERNS='^plugins/'
expect_run "an invalid regular expression runs"               true  EVENT_NAME=pull_request BASE_SHA="$base" PATTERNS='^(plugins/'

# Unreachable origin: the fetch fails, so the checks run.
n=101; mkrepo; git -C "$repo" remote set-url origin "$work/does-not-exist"
expect_run "an unreachable origin runs"                       true  EVENT_NAME=pull_request BASE_SHA="$(git -C "$repo" rev-parse HEAD~1)" PATTERNS='^plugins/'

# Empty diff (HEAD equals the base): nothing was seen, so the checks run.
n=102; mkrepo
expect_run "an empty diff runs"                               true  EVENT_NAME=pull_request BASE_SHA="$(git -C "$repo" rev-parse HEAD)" PATTERNS='^plugins/'

# Shallow checkout (what actions/checkout does by default): HEAD has no parent, the base is fetched at depth 1.
n=103; mkrepo
sh="$work/shallow"; git clone -q --depth=1 "file://$repo" "$sh"
shbase="$(git -C "$repo" rev-parse HEAD~1)"
for pat in '^plugins/:false:unwatched' '^docs/:true:watched'; do
  IFS=: read -r p want what <<< "$pat"
  got="$(cd "$sh" && EVENT_NAME=pull_request BASE_SHA="$shbase" PATTERNS="$p" bash "$script" 2>/dev/null | grep -E '^run=' || true)"
  if [ "$got" = "run=$want" ]; then echo "ok   shallow clone, $what change is $want"; else echo "FAIL shallow clone, $what: [$got]"; fails=$((fails + 1)); fi
done

# A deleted file and a file moved out of a watched path both count for the old path.
n=104; repo="$work/m$n"; git init -q "$repo"
( cd "$repo"; git config user.email t@example.invalid; git config user.name t; git remote add origin "$repo"
  mkdir plugins; echo x > plugins/a.md; echo y > plugins/b.md; git add -A; git commit -q -m base
  git rev-parse HEAD > "$work/b104"; git rm -q plugins/a.md; mkdir -p docs; git mv plugins/b.md docs/b.md; git commit -q -m change )
expect_run "a deleted or moved-out watched file runs"         true  EVENT_NAME=pull_request BASE_SHA="$(cat "$work/b104")" PATTERNS='^plugins/'

# GITHUB_OUTPUT receives the result too.
n=105; mkrepo; out="$work/gh-output"; : > "$out"
( cd "$repo"; EVENT_NAME=pull_request BASE_SHA="$(git rev-parse HEAD~1)" PATTERNS='^docs/' GITHUB_OUTPUT="$out" bash "$script" >/dev/null 2>&1 )
if [ "$(cat "$out")" = "run=true" ]; then echo "ok   result is appended to GITHUB_OUTPUT"; else echo "FAIL GITHUB_OUTPUT: [$(cat "$out")]"; fails=$((fails + 1)); fi

if [ "$fails" -ne 0 ]; then echo "$fails test(s) failed"; exit 1; fi
echo "all changed-paths-scope tests passed"
