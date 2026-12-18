#!/usr/bin/env bash
# Tests .github/scripts/mcp-smoke-docker.sh offline with a stubbed docker: the install and the four smoke runs
# must all succeed, and any failing docker run must fail the script before the next run starts.
# Run from anywhere inside the repository: bash .github/scripts/test-mcp-smoke-docker.sh
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
script="$root/.github/scripts/mcp-smoke-docker.sh"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/tmp"
fails=0

cat > "$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
# Stub docker: logs each call and fails on call number DOCKER_FAIL_AT (0 = never).
n=$(( $(cat "$STUB_COUNT" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$STUB_COUNT"
printf '%s\n' "$*" >> "$STUB_LOG"
if [ "$n" = "${DOCKER_FAIL_AT:-0}" ]; then echo "stub: docker failure" >&2; exit 1; fi
exit 0
STUB
chmod +x "$work/bin/docker"

printf 'fictitious tarball\n' > "$work/zn-gate-test.tgz"

# run_case <label> <fail at call> <tarball>
run_case() {
  local label="$1" fail_at="$2" tgz="$3"
  local dir="$work/$label"
  mkdir -p "$dir"; : > "$dir/log"; echo 0 > "$dir/count"
  status=0
  (cd "$root" && env PATH="$work/bin:$PATH" STUB_LOG="$dir/log" STUB_COUNT="$dir/count" \
     DOCKER_FAIL_AT="$fail_at" TMPDIR="$work/tmp" bash "$script" "$tgz") > "$dir/out" 2>&1 || status=$?
  calls="$(wc -l < "$dir/log" | tr -d ' ')"
}

check() { # <label> <expected> <got>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$2], got [$3]"; fails=$((fails + 1)); fi
}

run_case all-ok 0 "$work/zn-gate-test.tgz"
check "all runs succeed: exit 0" "0" "$status"
check "one install plus four smoke runs" "5" "$calls"
check "every smoke run has no network" "4" "$(grep -c -- '--network none' "$work/all-ok/log" || true)"
check "each smoke run uses a different protocol version" "4" \
  "$(grep -o 'MCP_SMOKE_PROTOCOL=[^ ]*' "$work/all-ok/log" | sort -u | wc -l | tr -d ' ')"

run_case install-fails 1 "$work/zn-gate-test.tgz"
check "a failing install fails the script" "1" "$([ "$status" -ne 0 ] && echo 1 || echo 0)"
check "no smoke run starts after a failed install" "1" "$calls"

run_case smoke-fails 3 "$work/zn-gate-test.tgz"
check "a failing smoke run fails the script" "1" "$([ "$status" -ne 0 ] && echo 1 || echo 0)"
check "the runs stop at the failing protocol" "3" "$calls"

run_case no-tarball 0 "$work/missing.tgz"
check "a missing tarball fails the script" "1" "$([ "$status" -ne 0 ] && echo 1 || echo 0)"
check "a missing tarball fails before docker runs" "0" "$calls"

if [ "$fails" -gt 0 ]; then echo "$fails failed"; exit 1; fi
echo "all passed"
