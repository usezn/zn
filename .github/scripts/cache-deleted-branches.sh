#!/usr/bin/env bash
# Lists the Actions caches of branches that no longer exist.
#
# Input (stdin), tab separated, one cache per line: id, key, ref, size in bytes, created_at.
# Argument 1: a file with the names of the branches that exist, one per line.
# Environment: REPO (owner/name) and GH_TOKEN. gh is used only to check a cache whose branch the listing does not show.
# Output (stdout), tab separated: id, ref, size in bytes, for each cache of a deleted branch.
# Only refs/heads/<branch> refs are considered. Merge queue refs (refs/heads/gh-readonly-queue/...),
# pull request refs and tags are never listed here, and nothing is ever deleted here.
# main and next are never listed.
# The branch file must list both main and next. Any other list (empty, failed or truncated) is refused:
# nothing is listed and the exit status is 1, so the caches of live branches cannot be taken for deleted ones.
# Each branch missing from the listing is then checked one by one with GitHub: 404 means it is gone and its
# caches are listed; 200 means it exists and its caches are kept ("kept: branch exists" on stderr). Any other
# answer, or a failed lookup, fails closed: nothing is listed and the exit status is 1.
set -euo pipefail

branches="${1:?usage: cache-deleted-branches.sh <branches file> < caches.tsv}"
if ! grep -Fxq main "$branches" 2>/dev/null || ! grep -Fxq next "$branches" 2>/dev/null; then
  echo "branch list lacks main or next (empty, failed or truncated); refusing to list any cache" >&2
  cat > /dev/null
  exit 1
fi
repo="${REPO:-}"
if [ -z "$repo" ]; then
  echo "REPO is not set; refusing to list any cache" >&2
  cat > /dev/null
  exit 1
fi

candidates="$(awk -F '\t' -v branches="$branches" '
  BEGIN { while ((getline b < branches) > 0) if (b != "") live[b] = 1 }
  $3 !~ /^refs\/heads\// { next }
  $3 ~ /^refs\/heads\/gh-readonly-queue\// { next }
  {
    b = $3; sub(/^refs\/heads\//, "", b)
    if (b == "main" || b == "next") next
    if (!(b in live)) print $1 "\t" $3 "\t" $4 "\t" b
  }
')"

out=""
declare -A verdict=()
while IFS=$'\t' read -r id ref size branch; do
  [ -n "$id" ] || continue
  if [ -z "${verdict[$branch]:-}" ]; then
    encoded="$(python3 -I -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$branch")"
    if msg="$(gh api "repos/$repo/branches/$encoded" 2>&1 >/dev/null)"; then
      verdict[$branch]=alive
    elif [[ "$msg" == *"HTTP 404"* ]]; then
      verdict[$branch]=gone
    else
      echo "branch lookup failed for $branch; refusing to list any cache: $msg" >&2
      exit 1
    fi
  fi
  case "${verdict[$branch]}" in
    gone) out+="$id"$'\t'"$ref"$'\t'"$size"$'\n' ;;
    *) echo "kept: branch exists: $branch" >&2 ;;
  esac
done <<< "$candidates"

printf '%s' "$out"
