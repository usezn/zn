#!/usr/bin/env bash
# Tests .github/scripts/cache-deleted-branches.sh with made-up cache lists and a stubbed gh.
# Run from anywhere inside the repository: bash .github/scripts/test-cache-deleted-branches.sh
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
script="$root/.github/scripts/cache-deleted-branches.sh"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
fails=0
t=$'\t'
mkdir -p "$work/bin"

# Offline gh stub. Branch lookups only: a line "<branch> live" answers 200, "<branch> error" answers 500,
# any other branch answers 404. Every call is logged; a call that is not a branch lookup fails the run.
cat > "$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_LOG"
case "$*" in
  *"/branches/"*) ;;
  *) echo "UNEXPECTED gh call: $*" >&2; exit 2 ;;
esac
args="$*"; name="${args##*/branches/}"; name="${name%% *}"; name="${name//%2F//}"
state="$(awk -v n="$name" '$1 == n { print $2 }' "$BRANCH_STATES" | head -n 1)"
case "$state" in
  live) echo "{}"; exit 0 ;;
  error) echo "HTTP 500" >&2; exit 1 ;;
  *) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
esac
STUB
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" REPO=zn/example STUB_LOG="$work/gh.log" BRANCH_STATES="$work/branch-states.txt"
: > "$STUB_LOG"; : > "$BRANCH_STATES"

printf 'main\nnext\nrelease/1.14.0\nfeature/live\n' > "$work/branches.txt"
printf 'main\nnext\n' > "$work/main-next-only.txt"
printf 'feature/live\n' > "$work/no-main-next.txt"
printf 'main\n' > "$work/main-only.txt"
printf 'next\n' > "$work/next-only.txt"
: > "$work/empty.txt"

# states <line>...: sets the answers of the branch lookups for the next cases.
states() { printf '%s\n' "$@" > "$BRANCH_STATES"; }

# check <label> <branches file> <expected ids, space separated> <input lines...>
check() {
  local label="$1" file="$2" expected="$3"; shift 3
  local got
  got="$(printf '%s\n' "$@" | bash "$script" "$file" 2>/dev/null | cut -f1 | sort -n | tr '\n' ' ' | sed 's/ $//')"
  if [ "$got" = "$expected" ]; then echo "ok   $label"; else echo "FAIL $label: expected [$expected], got [$got]"; fails=$((fails + 1)); fi
}

# refuse <label> <branches file> <input lines...>: the script must exit non-zero and print nothing.
refuse() {
  local label="$1" file="$2"; shift 2
  local got status=0
  got="$(printf '%s\n' "$@" | bash "$script" "$file" 2>/dev/null)" || status=$?
  if [ "$status" -ne 0 ] && [ -z "$got" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label: exit status $status, output [$got]"; fails=$((fails + 1))
  fi
}
row() { printf '%s\tk%s\t%s\t%s\t%s' "$1" "$1" "$2" "$3" "2026-10-01T00:00:00Z"; }

check "cache of a deleted branch is listed" "$work/branches.txt" "1" \
  "$(row 1 refs/heads/feature/gone 100)" "$(row 2 refs/heads/feature/live 100)"
check "branches with a slash in the name are matched whole" "$work/branches.txt" "1" \
  "$(row 1 refs/heads/release/1.13.0 100)" "$(row 2 refs/heads/release/1.14.0 100)"
check "a prefix of an existing branch is not that branch" "$work/branches.txt" "1" \
  "$(row 1 refs/heads/feature 100)" "$(row 2 refs/heads/feature/live 100)"
check "merge queue refs are never listed" "$work/branches.txt" "" \
  "$(row 1 refs/heads/gh-readonly-queue/next/pr-5-abc 100)"
check "pull request refs and tags are never listed" "$work/branches.txt" "" \
  "$(row 1 refs/pull/5/merge 100)" "$(row 2 refs/tags/v1.0.0 100)"
check "main and next are never listed" "$work/main-next-only.txt" "3" \
  "$(row 1 refs/heads/main 100)" "$(row 2 refs/heads/next 100)" "$(row 3 refs/heads/old 100)"
refuse "an empty branch list is refused" "$work/empty.txt" \
  "$(row 1 refs/heads/feature/gone 100)"
refuse "a branch list without main and next (truncated listing) is refused" "$work/no-main-next.txt" \
  "$(row 2 refs/heads/feature/live 100)"
refuse "a branch list with main but without next is refused" "$work/main-only.txt" \
  "$(row 2 refs/heads/feature/live 100)"
refuse "a branch list with next but without main is refused" "$work/next-only.txt" \
  "$(row 2 refs/heads/feature/live 100)"
refuse "a missing branch file is refused" "$work/missing.txt" \
  "$(row 2 refs/heads/feature/live 100)"

# Omitted live branch: the listing has only main and next, so the lookup answers 200 and its cache is kept.
states "feature/live live"
check "listing with only main and next keeps the cache of an omitted live branch" "$work/main-next-only.txt" "1" \
  "$(row 1 refs/heads/feature/gone 100)" "$(row 2 refs/heads/feature/live 100)"
if grep -qF 'repos/zn/example/branches/feature%2Flive' "$STUB_LOG"; then
  echo "ok   the omitted branch was looked up by name"
else
  echo "FAIL the omitted branch was not looked up by name"; fails=$((fails + 1))
fi
check "a live branch answered 200 is kept with no deleted caches listed" "$work/main-next-only.txt" "" \
  "$(row 2 refs/heads/feature/live 100)"

# Lookup error: the run fails closed, even though another candidate is a deleted branch.
states "feature/err error"
refuse "a lookup error for an omitted branch fails closed" "$work/main-next-only.txt" \
  "$(row 1 refs/heads/feature/gone 100)" "$(row 2 refs/heads/feature/err 100)"
states
status=0
got="$(row 1 refs/heads/feature/gone 100 | env -u REPO bash "$script" "$work/branches.txt" 2>/dev/null)" || status=$?
if [ "$status" -ne 0 ] && [ -z "$got" ]; then
  echo "ok   a missing REPO refuses to list any cache"
else
  echo "FAIL a missing REPO: exit status $status, output [$got]"; fails=$((fails + 1))
fi

# Output columns: id, ref, size.
states
out="$(row 7 refs/heads/gone 4096 | bash "$script" "$work/branches.txt")"
if [ "$out" = "7${t}refs/heads/gone${t}4096" ]; then echo "ok   output columns"; else echo "FAIL output columns: [$out]"; fails=$((fails + 1)); fi

if [ "$fails" -gt 0 ]; then echo "$fails failed"; exit 1; fi
echo "all passed"
