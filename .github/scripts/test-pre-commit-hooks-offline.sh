#!/usr/bin/env bash
# Runs .github/scripts/test-pre-commit-hooks.sh offline: pre-commit, npm and a python3 wrapper are stubs on PATH.
# The control run must pass. The broken cases must fail the run, and the failure must say that the
# negative check saw a crash rather than the expected rejection.
# Run from anywhere inside the repository: bash .github/scripts/test-pre-commit-hooks-offline.sh
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
script="$root/.github/scripts/test-pre-commit-hooks.sh"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/tmp"
fails=0
real_python3="$(command -v python3)"

cat > "$work/bin/python3" <<'STUB'
#!/usr/bin/env bash
# Stub python3: the real one, except that the two negative schema cases fail with an import error when BREAK_NEGATIVES is set.
case " $* " in
  *stale.yaml*|*unpinned.yaml*)
    if [ -n "${BREAK_NEGATIVES:-}" ]; then echo "ModuleNotFoundError: No module named 'yaml'" >&2; exit 1; fi ;;
esac
exec "$REAL_PYTHON3" "$@"
STUB
cat > "$work/bin/npm" <<'STUB'
#!/usr/bin/env bash
# Stub npm: "npm pack --pack-destination DIR" writes a fictitious tarball into DIR and prints its name.
printf 'npm %s\n' "$*" >> "$STUB_LOG"
dest=""; prev=""
for a in "$@"; do if [ "$prev" = "--pack-destination" ]; then dest="$a"; fi; prev="$a"; done
name="zn-gate-stub.tgz"; : > "$dest/$name"; echo "$name"
STUB
cat > "$work/bin/pre-commit" <<'STUB'
#!/usr/bin/env bash
# Stub pre-commit "try-repo HOOKS ID --all-files": the hook fails when its planted input exists in the repository,
# with the output shape of the real zn-gate. BREAK_HOOKS makes the planted run crash with a traceback instead.
printf 'pre-commit %s\n' "$*" >> "$STUB_LOG"
case "$3" in
  zn-gate-scan)
    if [ -f bad.md ]; then
      if [ -n "${BREAK_HOOKS:-}" ]; then echo "Traceback (most recent call last):" >&2; echo "TypeError: stub crash" >&2; exit 1; fi
      echo "Audit Result : FAILED - 1 THREAT(S) FOUND"; exit 1
    fi ;;
  zn-audit)
    if grep -q curl .claude/settings.json 2>/dev/null; then
      if [ -n "${BREAK_HOOKS:-}" ]; then echo "Traceback (most recent call last):" >&2; echo "TypeError: stub crash" >&2; exit 1; fi
      echo "2 findings (1 critical, 1 high, 0 medium, 0 low) in 1 file. Failing: severity >= high."; exit 1
    fi ;;
esac
# Clean run: print the result line as the real tool does. A hook with no file it covers is Skipped.
# SKIP_CLEAN makes every hook report Skipped, the way a clean repository with no covered file does.
name=""; covered=""
case "$3" in
  zn-gate-scan) name="zn-gate scan"; covered=1 ;;
  zn-audit) name="zn audit"; if [ -f .claude/settings.json ]; then covered=1; fi ;;
esac
if [ -n "$covered" ] && [ -z "${SKIP_CLEAN:-}" ]; then echo "$name....Passed"; else echo "$name....(no files to check)Skipped"; fi
exit 0
STUB
chmod +x "$work/bin/"*

# run_case <label> <BREAK_NEGATIVES value or empty> [BREAK_HOOKS value]; sets status and the output and log paths.
run_case() {
  local label="$1" brk="$2" brkh="${3:-}"
  local dir="$work/$label"
  mkdir -p "$dir"
  status=0
  (cd "$root" && env PATH="$work/bin:$PATH" REAL_PYTHON3="$real_python3" STUB_LOG="$dir/log" \
     BREAK_NEGATIVES="$brk" BREAK_HOOKS="$brkh" SKIP_CLEAN="${SKIP_CLEAN:-}" TMPDIR="$work/tmp" bash "$script") > "$dir/out" 2>&1 || status=$?
}

# Control: the stubs and the real script agree, so the run passes and shows the four pre-commit runs.
run_case control ""
if [ "$status" -eq 0 ] && grep -q "pre-commit hooks test OK" "$work/control/out"; then
  echo "ok   control run passes with stubs"
else
  echo "FAIL control run: status $status"; sed 's/^/     /' "$work/control/out" | tail -20; fails=$((fails + 1))
fi
calls="$(grep -c 'pre-commit try-repo' "$work/control/log" || true)"
if [ "$calls" = "4" ]; then echo "ok   four hook runs (2 clean, 2 planted)"; else echo "FAIL hook runs: expected 4, got $calls"; fails=$((fails + 1)); fi

# A crash in the negative schema checks (broken yaml import) must not count as a rejection.
run_case broken-negatives 1
if [ "$status" -ne 0 ] && grep -q "exit 1, but not the expected rejection" "$work/broken-negatives/out"; then
  echo "ok   broken negative schema checks fail the run (a crash is not a rejection)"
else
  echo "FAIL broken negative schema checks: status $status"; sed 's/^/     /' "$work/broken-negatives/out" | tail -20; fails=$((fails + 1))
fi

# A crash in the planted-finding hook run must not count as a finding.
run_case broken-hooks "" 1
if [ "$status" -ne 0 ] && grep -q "exit 1, but not the expected rejection" "$work/broken-hooks/out"; then
  echo "ok   crashing hook on a planted finding fails the run (a crash is not a finding)"
else
  echo "FAIL crashing hook: status $status"; sed 's/^/     /' "$work/broken-hooks/out" | tail -20; fails=$((fails + 1))
fi

# A clean pass where the hook is Skipped (no covered file) proves nothing and must fail the run.
SKIP_CLEAN=1 run_case clean-skipped ""
if [ "$status" -ne 0 ] && grep -q "the hook did not run on any file" "$work/clean-skipped/out"; then
  echo "ok   skipped clean pass fails the run (the hook must actually run)"
else
  echo "FAIL skipped clean pass: status $status"; sed 's/^/     /' "$work/clean-skipped/out" | tail -20; fails=$((fails + 1))
fi

if [ "$fails" -gt 0 ]; then echo "$fails failed"; exit 1; fi
echo "all passed"
