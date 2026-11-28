#!/usr/bin/env bash
# Tests .github/scripts/quick-scope.sh: for each changed path, which checks of the "Quick checks" workflow run.
# Usage: bash .github/scripts/test-quick-scope.sh   (from the repository root; uses a temporary git repository)
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/quick-scope.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/quick-scope-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
fail=0

git -C "$work" init -q
git -C "$work" config user.email test@example.invalid
git -C "$work" config user.name test
echo base > "$work/base.txt"
git -C "$work" add -A
git -C "$work" commit -q -m base

# check "<event>" "<base ref or push ref>" "<changed path>" "<space separated checks that must be true>"
check() {
  local event="$1" ref="$2" path="$3" want="$4" before out got c
  before="$(git -C "$work" rev-parse HEAD)"
  mkdir -p "$work/$(dirname "$path")"
  echo "$RANDOM" > "$work/$path"
  git -C "$work" add -A
  git -C "$work" commit -q -m change
  if [ "$event" = "pull_request" ]; then
    out="$(cd "$work" && EVENT_NAME=pull_request BASE_REF="$ref" bash "$script")"
  elif [ "$event" = "merge_group" ]; then
    out="$(cd "$work" && EVENT_NAME=merge_group MERGE_BASE_SHA="$before" bash "$script")"
  else
    out="$(cd "$work" && EVENT_NAME=push REF="$ref" BEFORE="$before" bash "$script")"
  fi
  got=""
  for c in $(printf '%s\n' "$out" | sed -n 's/^\([a-z]*\)=true$/\1/p' | grep -v '^any$' | sort); do got="$got $c"; done
  got="${got# }"
  read -ra want_arr <<< "$want"
  want="$(printf '%s\n' "${want_arr[@]}" | sort | tr '\n' ' ')"; want="${want% }"
  if [ "$got" != "$want" ]; then
    echo "FAIL $event $ref $path: got [$got], want [$want]"
    fail=1
  fi
}

check pull_request next src/main.rs "changelog"
check pull_request next docs/cli.md "changelog markdownlint doclinks typos links snippets"
check pull_request main README.md "changelog markdownlint doclinks typos links snippets"
check pull_request next README-extra.md "changelog markdownlint typos links"
check pull_request next packages/zn-gate/README.md "changelog markdownlint doclinks typos links packagelint snippets"
check pull_request next packages/zn-gate/lib/a.js "changelog packagelint snippets"
check pull_request next packages/zn-gate/package.json "changelog packagelint snippets hooks"
check pull_request next packages/zn-gate-py/setup.py "changelog packagelint snippets"
check pull_request next changelog.d/x.md "changelog typos links fragmentnames"
check pull_request next changelog.d/README.md "changelog markdownlint doclinks typos links fragmentnames"
check pull_request next .github/scripts/check-changelog-fragment-names.mjs "changelog fragmentnames"
check pull_request next .github/scripts/check-docs-examples-commands.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-examples-names.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-examples-sections.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-titles.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-cli-headings.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-cheatsheet-commands.mjs "changelog markdownlint"
check pull_request next .github/scripts/summarize-docs-pages.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-security-advisory-links.mjs "changelog markdownlint"
check pull_request next SECURITY.md "changelog markdownlint links doclinks"
check pull_request next .github/scripts/check-docs-tables.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-command-names.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-changelog-security-links.mjs "changelog doclinks"
check pull_request next CHANGELOG.md "changelog doclinks links markdownlint"
check pull_request next .github/scripts/check-readme-entry-points.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-examples-index.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-examples-index.test.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-examples-index-targets.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-examples-index-targets.test.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-no-simply-just.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-last-reviewed.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-anchors.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-wording.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-todo.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-bash-quotes.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-code-trailing-space.mjs "changelog markdownlint"
check pull_request next scripts/run.sh "changelog shellcheck"
check pull_request next .github/workflows/other.yml "changelog wfheader timeouts wfformat"
check pull_request next scripts/check-docs-https.sh "changelog markdownlint shellcheck"
check pull_request next scripts/test-check-docs-https.sh "changelog markdownlint shellcheck"
check pull_request next .github/scripts/check-docs-fences.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-docs-fences.test.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-changelog-dates.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-workflow-header.mjs "changelog wfheader"
check pull_request next .github/scripts/check-workflow-first-line.mjs "changelog wfheader"
check pull_request next .github/scripts/changed-workflows-summary.mjs "changelog wfheader"
check pull_request next .github/scripts/check-timeouts.mjs "changelog timeouts"
check pull_request next .github/scripts/check-workflow-format.mjs "changelog wfformat"
check pull_request next action.yml "changelog markdownlint actioninputs"
check pull_request next .github/scripts/check-action-inputs-documented.mjs "changelog markdownlint"
check pull_request next .github/scripts/check-action-inputs.mjs "changelog actioninputs"
check pull_request next .github/scripts/check-heavy-jobs-gating.mjs "changelog timeouts"
check pull_request next .github/package-lint-requirements.txt "changelog packagelint"
check pull_request next .pre-commit-hooks.yaml "changelog hooks"
check pull_request next .typos.toml "changelog typos"
check pull_request next .github/lychee.toml "changelog links"
check pull_request next .github/workflows/quick-checks.yml "changelog markdownlint typos links shellcheck wfheader timeouts wfformat actioninputs packagelint hooks snippets scopetest doclinks fragmentnames"
check pull_request next .github/scripts/test-quick-scope.sh "changelog shellcheck scopetest"
check push refs/heads/next .github/scripts/quick-scope.sh "markdownlint typos links shellcheck wfheader timeouts wfformat actioninputs packagelint hooks snippets scopetest doclinks fragmentnames"
check pull_request release/1.0 src/lib.rs "changelog"
check pull_request feature-base docs/cli.md "changelog"
check push refs/heads/main docs/cli.md "markdownlint doclinks snippets"
check push refs/heads/next docs/cli.md "markdownlint doclinks"
check push refs/heads/next scripts/run.sh "shellcheck"
check push refs/heads/main packages/zn-gate/package.json "packagelint snippets hooks"
check push refs/heads/release/1.0 docs/cli.md ""
# The merge queue: the rules of a push to next, against the base branch tip.
check merge_group - docs/cli.md "markdownlint doclinks"
check merge_group - .github/workflows/other.yml "wfheader timeouts wfformat"
check merge_group - scripts/run.sh "shellcheck"
check merge_group - packages/zn-gate/package.json "packagelint hooks"
check merge_group - src/main.rs ""
check merge_group - .github/workflows/quick-checks.yml "markdownlint typos links shellcheck wfheader timeouts wfformat actioninputs packagelint hooks snippets scopetest doclinks fragmentnames"

# A merge queue group whose base cannot be read runs everything but the changelog check.
out="$(cd "$work" && EVENT_NAME=merge_group MERGE_BASE_SHA=not-a-sha bash "$script")"
{ [ "$(printf '%s\n' "$out" | grep -c '=true$')" = 15 ] && printf '%s\n' "$out" | grep -qx 'changelog=false'; } || { echo "FAIL merge_group without a base"; fail=1; }
# The whole group counts, not only its last commit.
base="$(git -C "$work" rev-parse HEAD)"
echo "$RANDOM" > "$work/first.sh"; git -C "$work" add -A; git -C "$work" commit -q -m first
echo "$RANDOM" > "$work/second.txt"; git -C "$work" add -A; git -C "$work" commit -q -m second
out="$(cd "$work" && EVENT_NAME=merge_group MERGE_BASE_SHA="$base" bash "$script")"
printf '%s\n' "$out" | grep -qx 'shellcheck=true' || { echo "FAIL merge_group with two commits"; fail=1; }

# Manual runs run everything but the changelog check (pull requests only), the schedule runs only the doc snippets.
out="$(cd "$work" && EVENT_NAME=workflow_dispatch bash "$script")"
{ [ "$(printf '%s\n' "$out" | grep -c '=true$')" = 15 ] && printf '%s\n' "$out" | grep -qx 'changelog=false'; } || { echo "FAIL workflow_dispatch"; fail=1; }
out="$(cd "$work" && EVENT_NAME=schedule bash "$script")"
if ! { [ "$(printf '%s\n' "$out" | grep -c '=true$')" = 2 ] && printf '%s\n' "$out" | grep -qx 'snippets=true'; }; then
  echo "FAIL schedule"; fail=1
fi
# No usable base: run everything (the changelog check still needs a pull request).
out="$(cd "$work" && EVENT_NAME=push REF=refs/heads/main BEFORE=0000000000000000000000000000000000000000 bash "$script")"
{ [ "$(printf '%s\n' "$out" | grep -c '=true$')" = 15 ] && printf '%s\n' "$out" | grep -qx 'changelog=false'; } || { echo "FAIL push without before"; fail=1; }

[ "$fail" = 0 ] && echo "quick-scope: all cases pass"
exit "$fail"
