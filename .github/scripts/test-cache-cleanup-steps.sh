#!/usr/bin/env bash
# Runs the two deletion steps of .github/workflows/cache-cleanup.yml with a stubbed gh and made-up caches.
# Each step's run script is read from the workflow file. Checks that the deletions the stub receives are
# the ones each step reports, that a failed deletion is counted as an error, and that a dry run deletes nothing.
# Run from anywhere inside the repository: bash .github/scripts/test-cache-cleanup-steps.sh
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
wf="$root/.github/workflows/cache-cleanup.yml"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/runner"
fails=0
mb=1048576

# Fictitious caches. List fixture (id, ref, size), full fixture (id, key, ref, size, created_at).
printf '11\trefs/pull/5/merge\t%s\n12\trefs/pull/6/merge\t%s\n13\trefs/pull/7/merge\t%s\n14\trefs/heads/gh-readonly-queue/main/pr-9-abc\t%s\n15\trefs/heads/gh-readonly-queue/main/pr-10-def\t%s\n' \
  "$((2 * mb))" "$mb" "$mb" "$mb" "$mb" > "$work/list.tsv"
{
  printf '11\tk-pr5\trefs/pull/5/merge\t%s\t2026-10-01T00:00:00Z\n' "$((2 * mb))"
  printf '12\tk-pr6\trefs/pull/6/merge\t%s\t2026-10-01T00:00:00Z\n' "$mb"
  printf '13\tk-pr7\trefs/pull/7/merge\t%s\t2026-10-01T00:00:00Z\n' "$mb"
  printf '14\tk-q9\trefs/heads/gh-readonly-queue/main/pr-9-abc\t%s\t2026-10-01T00:00:00Z\n' "$mb"
  printf '15\tk-q10\trefs/heads/gh-readonly-queue/main/pr-10-def\t%s\t2026-10-01T00:00:00Z\n' "$mb"
  printf '21\tv0-rust-check-Linux-x64-aaaaaaaa-11111111\trefs/heads/main\t%s\t2026-10-01T00:00:00Z\n' "$mb"
  printf '22\tv0-rust-check-Linux-x64-bbbbbbbb-22222222\trefs/heads/main\t%s\t2026-10-02T00:00:00Z\n' "$mb"
  printf '31\tk-gone\trefs/heads/feature/gone\t%s\t2026-10-03T00:00:00Z\n' "$mb"
  printf '32\tk-live\trefs/heads/feature/live\t%s\t2026-10-03T00:00:00Z\n' "$mb"
} > "$work/full.tsv"

# Stub gh: every call goes to the log; the answers come from the fixtures.
cat > "$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
# Stub gh for the workflow steps. PR 7 has no state (lookup fails); PR 5 is closed and PR 6 open.
args="$*"
printf '%s\n' "$args" >> "$STUB_LOG"
case "$args" in
  *"-X DELETE"*)
    id="${args##*actions/caches/}"; id="${id%% *}"
    case " ${FAIL_IDS:-} " in *" $id "*) echo "HTTP 500" >&2; exit 1 ;; esac
    exit 0 ;;
  *pulls/7*) echo "HTTP 500" >&2; exit 1 ;;
  *pulls/5*) echo closed ;;
  *pulls/6*) echo open ;;
  *matching-refs*) echo refs/heads/gh-readonly-queue/main/pr-10-def ;;
  *"branches?"*)
    if [ -n "${BRANCHES_FAIL:-}" ]; then echo "HTTP 500" >&2; exit 1; fi
    printf 'main\nnext\nfeature/live\n' ;;
  *"/branches/"*)
    if [ -n "${LOOKUP_FAIL:-}" ]; then echo "HTTP 500" >&2; exit 1; fi
    case "$args" in *feature%2Flive*) echo "{}"; exit 0 ;; esac
    echo "HTTP 404" >&2; exit 1 ;;
  *"actions/caches"*".key"*) cat "$FULL_FIXTURE" ;;
  *"actions/caches"*) cat "$LIST_FIXTURE" ;;
  *) echo "UNEXPECTED $args" >&2; exit 2 ;;
esac
STUB
chmod +x "$work/bin/gh"

# Extract the run script of a named step of a named job.
extract() { # <job> <step name> <out file>
  python3 -I - "$wf" "$1" "$2" "$3" <<'PY'
import sys, yaml
wf, job, step, out = sys.argv[1:5]
data = yaml.safe_load(open(wf, encoding="utf-8"))
for s in data["jobs"][job]["steps"]:
    if s.get("name") == step:
        open(out, "w", encoding="utf-8").write(s["run"])
        # The step's own env keys, so the test only provides what the workflow step itself declares.
        open(out + ".env", "w", encoding="utf-8").write("".join("%s=%s\n" % (k, v) for k, v in (s.get("env") or {}).items()))
        break
else:
    sys.exit("step not found: " + step)
PY
}
pr_step="$work/closed-pr-step.sh"; br_step="$work/deleted-branches-step.sh"
extract closed-pull-requests "Delete caches of closed pull requests" "$pr_step"
extract deleted-branches "Delete caches of deleted branches" "$br_step"

# run_case <label> <step script> <DRY_RUN> <FAIL_IDS> <BRANCHES_FAIL>; sets status, log, summary.
run_case() {
  local label="$1" step="$2" dry="$3" failing="$4" bfail="$5" lfail="${6:-}"
  local dir="$work/$label"
  mkdir -p "$dir/runner"; : > "$dir/log"; : > "$dir/summary"
  status=0
  # REPO comes only from the step's env block (github.repository stands for zn/example), never from the test.
  local -a repo_env=()
  if grep -qxF 'REPO=${{ github.repository }}' "$step.env"; then repo_env=(REPO=zn/example); fi
  (cd "$root" && env -u REPO PATH="$work/bin:$PATH" STUB_LOG="$dir/log" LIST_FIXTURE="$work/list.tsv" \
     FULL_FIXTURE="$work/full.tsv" FAIL_IDS="$failing" BRANCHES_FAIL="$bfail" LOOKUP_FAIL="$lfail" "${repo_env[@]}" \
     RUNNER_TEMP="$dir/runner" GITHUB_STEP_SUMMARY="$dir/summary" DRY_RUN="$dry" \
     bash "$step") > "$dir/out" 2>&1 || status=$?
  log="$dir/log"; summary="$dir/summary"
}

deleted_ids() { grep -- '-X DELETE' "$1" | sed 's|.*actions/caches/||' | sort -n | tr '\n' ' ' | sed 's/ $//' || true; }
field() { # <summary file> <line prefix>: the number after the colon
  grep -E "^$2" "$1" | head -n 1 | sed -E 's/^[^:]*: ([0-9]+).*/\1/'
}
check() { # <label> <expected> <got>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$2], got [$3]"; fails=$((fails + 1)); fi
}

# The deleted-branches step needs REPO and GH_TOKEN for its per-branch lookups: the workflow step must declare both.
check "deleted-branches step declares REPO from github.repository" "1" "$(grep -cxF 'REPO=${{ github.repository }}' "$br_step.env" || true)"
check "deleted-branches step declares GH_TOKEN" "1" "$(grep -c '^GH_TOKEN=' "$br_step.env" || true)"

# Closed pull requests and merge queue, live run. Expected deletions: 11 (closed PR 5), 14 (finished queue run), 21 (superseded).
run_case pr-live "$pr_step" false "" ""
check "pr live: deletions the stub received" "11 14 21" "$(deleted_ids "$log")"
check "pr live: closed pull requests reported" "1" "$(field "$summary" "Caches of closed pull requests")"
check "pr live: queue deletions reported" "1" "$(field "$summary" "Caches of finished merge queue runs")"
check "pr live: superseded deletions reported" "1" "$(field "$summary" "Superseded caches of main")"
check "pr live: errors reported (PR 7 lookup)" "1" "$(field "$summary" "Errors")"
check "pr live: step fails because of the error" "1" "$status"

# A deletion that fails is attempted, reported as an error, and not counted as deleted.
run_case pr-fail "$pr_step" false "14" ""
check "pr fail: deletions attempted" "11 14 21" "$(deleted_ids "$log")"
check "pr fail: reported deletions equal attempts minus failures" "2" \
  "$(( $(field "$summary" "Caches of closed pull requests") + $(field "$summary" "Caches of finished merge queue runs") + $(field "$summary" "Superseded caches of main") ))"
check "pr fail: errors include the failed deletion" "2" "$(field "$summary" "Errors")"

# Dry run: nothing is deleted, the counts say what would be.
run_case pr-dry "$pr_step" true "" ""
check "pr dry run: no deletion request" "" "$(deleted_ids "$log")"
check "pr dry run: rows say would delete" "3" "$(grep -c 'would delete' "$summary" || true)"

# Deleted branches, live run: only cache 31 belongs to a branch that no longer exists.
run_case br-live "$br_step" false "" ""
check "branches live: deletions the stub received" "31" "$(deleted_ids "$log")"
check "branches live: deletions reported" "1" "$(field "$summary" "Caches of deleted branches")"
check "branches live: step succeeds" "0" "$status"

run_case br-fail "$br_step" false "31" ""
check "branches fail: step fails and reports the error" "1" "$status"
check "branches fail: no successful deletion reported" "0" "$(field "$summary" "Caches of deleted branches")"

run_case br-dry "$br_step" true "" ""
check "branches dry run: no deletion request" "" "$(deleted_ids "$log")"

run_case br-nolist "$br_step" false "" 1
check "branches listing failure: step fails" "1" "$([ "$status" -ne 0 ] && echo 1 || echo 0)"
check "branches listing failure: no deletion request" "" "$(deleted_ids "$log")"

# A branch lookup that fails stops the step before any deletion.
run_case br-lookup-fail "$br_step" false "" "" 1
check "branch lookup failure: step fails" "1" "$([ "$status" -ne 0 ] && echo 1 || echo 0)"
check "branch lookup failure: no deletion request" "" "$(deleted_ids "$log")"

if [ "$fails" -gt 0 ]; then echo "$fails failed"; exit 1; fi
echo "all passed"
