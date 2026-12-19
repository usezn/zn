"""Parity of the tool-result screen between Python and Node.js on one corpus of fictitious results.

Python side: zn_gate.guard.check_tool_result (the screen) and zn_gate.rules.sanitize_tool_result
(its form 2, the one integrations call). Node side: scanToolResult in packages/zn-gate/lib/guard.js,
run by tests/tool_result_screen_node.js on tests/tool_result_screen_corpus.json. Every value in the
corpus is fictitious: repeated letters, hex bytes that are not a payload, and a documentation key.

Each case is compared on allowed, rule, reason and truncated; the Python sanitize flag must agree
with the screen. No difference is known. A difference found later fails here; a bug gets a strict
expected failure (pytest.mark.xfail(strict=True)) naming its card, and an intended one is documented
where it is decided. The suite skips when node or the monorepo checkout is missing.
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from zn_gate.guard import check_tool_result
from zn_gate.rules import sanitize_tool_result

TESTS = Path(__file__).resolve().parent
NODE_PKG = TESTS.parents[1] / "zn-gate"
NODE_GUARD = NODE_PKG / "lib" / "guard.js"
NODE_RUNNER = TESTS / "tool_result_screen_node.js"
CORPUS = TESTS / "tool_result_screen_corpus.json"

def _build(spec):
    if isinstance(spec, dict):
        if "$text" in spec:
            return spec["$text"]["char"] * spec["$text"]["count"]
        if "$bytes" in spec:
            return bytes.fromhex(spec["$bytes"])
        if "$nest" in spec:
            value = spec["$nest"]["leaf"]
            for _ in range(spec["$nest"]["depth"]):
                value = [value] if spec["$nest"]["kind"] == "array" else {"n": value}
            return value
        return {k: _build(v) for k, v in spec.items()}
    if isinstance(spec, list):
        return [_build(v) for v in spec]
    return spec


def _python_results(cases):
    out = {}
    for case in cases:
        value = _build(case["value"])
        try:
            res = check_tool_result(value)
            san = sanitize_tool_result("example_tool", value)
            out[case["id"]] = {
                "allowed": res.allowed,
                "rule": res.rule,
                "reason": res.reason,
                "truncated": bool(res.truncated),
                "sanitize_safe": san["safe_to_ingest"],
            }
        except Exception as exc:  # the case is reported, not hidden
            out[case["id"]] = {"error": f"{type(exc).__name__}: {exc}"}
    return out


def _node_results():
    node = shutil.which("node")
    proc = subprocess.run(
        [node, str(NODE_RUNNER), str(NODE_GUARD), str(CORPUS)],
        capture_output=True, text=True, timeout=300,
    )
    assert proc.returncode == 0, proc.stderr
    return {row["id"]: row for row in json.loads(proc.stdout)}


@pytest.fixture(scope="module")
def results():
    if shutil.which("node") is None:
        pytest.skip("node is not installed")
    if not NODE_GUARD.exists():
        pytest.skip("the Node.js package is not in this checkout")
    cases = json.loads(CORPUS.read_text(encoding="utf-8"))
    return _python_results(cases), _node_results(), [c["id"] for c in cases]


def _case_ids():
    return [c["id"] for c in json.loads(CORPUS.read_text(encoding="utf-8"))]


@pytest.mark.parametrize("case_id", _case_ids())
def test_screen_verdict_matches_node(results, case_id):
    py, node, _ = results
    assert "error" not in py[case_id], py[case_id]
    assert "error" not in node[case_id], node[case_id]
    for field in ("allowed", "rule", "reason", "truncated"):
        py_value = py[case_id][field]
        node_value = node[case_id][field]
        assert py_value == node_value, f"{case_id}.{field}: python={py_value!r} node={node_value!r}"


@pytest.mark.parametrize("case_id", _case_ids())
def test_sanitize_safe_flag_matches_screen(results, case_id):
    py, node, _ = results
    assert "error" not in py[case_id], py[case_id]
    assert py[case_id]["sanitize_safe"] == py[case_id]["allowed"], case_id
    assert py[case_id]["sanitize_safe"] == node[case_id]["allowed"], case_id
