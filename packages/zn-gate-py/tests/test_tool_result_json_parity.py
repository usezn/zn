"""sanitize_tool_result on structured output writes the same sanitized_content as the Node package.

The fixture (tests/fixtures/tool_result_json_parity.json) holds fictitious outputs whose expected text was produced
by Node.js (lib/rules.js sanitizeToolResult with maskSecrets). Regenerate it from the Node package, never by hand.
"""

import json
from pathlib import Path

import pytest

from zn_gate.rules import sanitize_tool_result

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "tool_result_json_parity.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES, ids=[str(c["id"]) for c in CASES])
def test_structured_output_matches_node(case):
    expected = case["expected"]
    result = sanitize_tool_result(case["tool"], case["content"], mask_secrets=True)
    assert result["sanitized_content"] == expected["text"]
    assert result["safe_to_ingest"] is expected["safe"]
    assert result["secrets_redacted"] == expected["n"]
    if "rule" in expected:
        assert (result["assessment"].rule or None) == expected["rule"]
        assert result["truncated"] is expected["trunc"]


@pytest.mark.parametrize(
    "value, text",
    [
        ({"a": 1.0}, '{"a":1}'),
        ({"a": 1e16}, '{"a":10000000000000000}'),
        ({"a": 1e-7}, '{"a":1e-7}'),
        ({"a": -0.0}, '{"a":0}'),
        ({"b": 1, "a": 2}, '{"b":1,"a":2}'),
        ({"2": "x", "1": "y"}, '{"1":"y","2":"x"}'),
    ],
)
def test_plain_json_is_compact_with_javascript_forms(value, text):
    result = sanitize_tool_result("t", value, mask_secrets=True)
    assert result["sanitized_content"] == text
