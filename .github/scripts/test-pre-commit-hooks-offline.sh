#!/usr/bin/env bash
# Runs .github/scripts/test-pre-commit-hooks.sh offline: pre-commit, npm and a python3 wrapper are stubs on PATH.
# The control run must pass. Known finding: the two negative schema checks hide stderr with 2>/dev/null, so a
# crash (here a missing yaml module) counts as a correct rejection; the script then wrongly reports success.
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
# Stub pre-commit "try-repo HOOKS ID --all-files": the hook fails when its planted input exists in the repository.
printf 'pre-commit %s\n' "$*" >> "$STUB_LOG"
case "$3" in
  zn-gate-scan) if [ -f bad.md ]; then echo "stub: finding in bad.md" >&2; exit 1; fi ;;
  zn-audit) if [ -f .claude/settings.json ]; then echo "stub: finding in .claude" >&2; exit 1; fi ;;
esac
exit 0
STUB
chmod +x "$work/bin/"*

# run_case <label> <BREAK_NEGATIVES value or empty>; sets status and the output and log paths.
run_case() {
  local label="$1" brk="$2"
  local dir="$work/$label"
  mkdir -p "$dir"
  status=0
  (cd "$root" && env PATH="$work/bin:$PATH" REAL_PYTHON3="$real_python3" STUB_LOG="$dir/log" \
     BREAK_NEGATIVES="$brk" TMPDIR="$work/tmp" bash "$script") > "$dir/out" 2>&1 || status=$?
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

# Known finding: with the yaml import broken, the negative checks must not count as rejections.
run_case broken-negatives 1
if [ "$status" -ne 0 ]; then
  echo "ok   broken negative checks fail the run"
else
  echo "xfail broken negative checks still report success (finding present: 2>/dev/null hides the crash)"
fi

if [ "$fails" -gt 0 ]; then echo "$fails failed"; exit 1; fi
echo "all passed"
