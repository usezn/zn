"""zn-gate stats: names read from stats.json print without escape sequences or control characters.

The expected lines are the same as in packages/zn-gate/test/stats_control_chars.test.js, so both packages print the same text.
"""
import datetime
import json

from zn_gate import stats

TODAY = datetime.date(2026, 10, 14)
ESC, BEL, CR, DEL, C1_CSI = (chr(n) for n in (27, 7, 13, 127, 0x9B))
COUNTS = {"checked": 3, "blocked": 1, "warned": 0, "redacted": 2}
KEYS = [
    "hook:colour" + ESC + "[31mred" + ESC + "[0m",
    "hook:clip" + ESC + "]52;c;ZXZpbA==" + BEL + "end",
    "hook:over" + CR + "written",
    "hook:c1" + C1_CSI + "31mx",
    "hook:del" + DEL + "char",
    "shield:unicode-é中",
    "hook:plain-agent",
]
EXPECTED_AGENT_LINES = [
    "    colour red  (agent hooks): 3 events, 1 blocked, 2 replaced",
    "    clip ]52;c;ZXZpbA== end (agent hooks): 3 events, 1 blocked, 2 replaced",
    "    over written (agent hooks): 3 events, 1 blocked, 2 replaced",
    "    c1 31mx (agent hooks): 3 events, 1 blocked, 2 replaced",
    "    del char (agent hooks): 3 events, 1 blocked, 2 replaced",
    "    unicode-é中 (shield (wrapped MCP servers)): 3 events, 1 blocked, 2 replaced",
    "    plain-agent (agent hooks): 3 events, 1 blocked, 2 replaced",
]


def test_names_print_without_control_characters(tmp_path, monkeypatch):
    monkeypatch.setenv("ZN_HOME", str(tmp_path))
    entries = {k: dict(COUNTS, detections={"AWS_KEY" + ESC + "[31m": 2, "GITHUB_TOKEN": 1}) for k in KEYS}
    (tmp_path / "stats.json").write_text(json.dumps({"version": 1, "days": {TODAY.isoformat(): entries}, "events": {}}), encoding="utf-8")
    text = stats.render(stats.summary(now=TODAY))
    assert not any((ord(c) < 32 and c != "\n") or 127 <= ord(c) <= 159 for c in text)
    lines = text.split("\n")
    for want in EXPECTED_AGENT_LINES:
        assert want in lines, want
    assert "Secret types found: AWS_KEY  14, GITHUB_TOKEN 7" in text
