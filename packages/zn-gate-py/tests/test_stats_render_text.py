"""stats.render on summary dicts built by hand: exact text for no activity, one event and many events."""

from zn_gate import stats

FOOTER = ("  These counts stay on this machine. Sharing pseudonymous daily counts is opt-in: "
          "`npx zn-gate stats share show`.")


def make_summary(days=30, since=None, total=None, by_key=None, detections=None):
    base = {"checked": 0, "blocked": 0, "warned": 0, "redacted": 0}
    base.update(total or {})
    return {"days": days, "since": since, "total": base, "byKey": by_key or {},
            "detections": detections or {}, "events": {}}


def assert_clean(text):
    assert text.endswith("\n")
    assert not text.endswith("\n\n")
    for line in text.split("\n")[:-1]:
        assert line == line.rstrip(), repr(line)


def test_empty_summary_exact_text():
    text = stats.render(make_summary())
    assert text == (
        "zn-gate on this machine, last 30 days:\n"
        "\n"
        "  Nothing recorded yet. Counts are written by zn-gate's agent hooks, MCP tools and shield proxy (npm package).\n"
        "\n"
        + FOOTER + "\n"
    )
    assert_clean(text)


def test_empty_summary_ignores_stray_keys_and_detections():
    # Zero totals mean "nothing recorded", even when other fields are filled in.
    s = make_summary(days=1, since="2026-01-02", by_key={"hook:agent-a": {"checked": 0, "blocked": 0,
                                                                         "warned": 0, "redacted": 0}},
                     detections={"FAKE_KEY": 1})
    text = stats.render(s)
    assert_clean(text)
    assert text.startswith("zn-gate on this machine, last 1 day (counting since 2026-01-02):\n\n")
    assert "Nothing recorded yet" in text
    assert "By agent" not in text and "Secret types found" not in text and "FAKE_KEY" not in text


def test_one_event_exact_text():
    s = make_summary(days=1, since="2026-01-02", total={"checked": 1},
                     by_key={"hook:agent-a": {"checked": 1, "blocked": 0, "warned": 0, "redacted": 0}})
    text = stats.render(s)
    assert text == (
        "zn-gate on this machine, last 1 day (counting since 2026-01-02):\n"
        "\n"
        "  1 events checked (prompts, tool calls and tool results)\n"
        "  0 blocked (a secret file read, a pasted secret, a prompt injection or a risky call)\n"
        "  0 secret values replaced before the model saw them\n"
        "\n"
        "  By agent:\n"
        "    agent-a (agent hooks): 1 events, 0 blocked, 0 replaced\n"
        "\n"
        + FOOTER + "\n"
    )
    assert_clean(text)


def test_many_events_grouping_order_and_limits():
    by_key = {
        "mcp:agent-b": {"checked": 20, "blocked": 1, "warned": 0, "redacted": 2},
        "hook:agent-a": {"checked": 1234567, "blocked": 1500, "warned": 3, "redacted": 9999},
        "custom:tool-c": {"checked": 5, "blocked": 0, "warned": 0, "redacted": 0},
    }
    detections = {"TYPE_%02d" % i: 100 + i for i in range(10)}
    s = make_summary(days=7, since="2026-01-01",
                     total={"checked": 1234592, "blocked": 1501, "warned": 3, "redacted": 10001},
                     by_key=by_key, detections=detections)
    text = stats.render(s)
    assert_clean(text)
    lines = text.splitlines()
    assert lines[0] == "zn-gate on this machine, last 7 days (counting since 2026-01-01):"
    assert "  1,234,592 events checked (prompts, tool calls and tool results)" in lines
    assert any(l.startswith("  1,501 blocked (") for l in lines)
    assert "  10,001 secret values replaced before the model saw them" in lines
    assert "  3 warnings" in lines

    types = [l for l in lines if l.startswith("  Secret types found: ")]
    assert len(types) == 1
    shown = types[0][len("  Secret types found: "):].split(", ")
    assert shown == ["TYPE_%02d %d" % (i, 100 + i) for i in range(9, 1, -1)]

    agents = lines[lines.index("  By agent:") + 1:lines.index(FOOTER) - 1]
    assert agents == [
        "    agent-a (agent hooks): 1,234,567 events, 1,500 blocked, 9,999 replaced",
        "    agent-b (MCP tools): 20 events, 1 blocked, 2 replaced",
        "    tool-c (custom): 5 events, 0 blocked, 0 replaced",
    ]
    assert lines[-1] == FOOTER
    assert "\n\n\n" not in text


def test_non_ascii_names_survive():
    s = make_summary(days=2, since="2026-01-01", total={"checked": 3, "redacted": 1},
                     by_key={"hook:agénte-ü": {"checked": 2, "blocked": 0, "warned": 0, "redacted": 1},
                             "shield:代理": {"checked": 1, "blocked": 0, "warned": 0, "redacted": 0}},
                     detections={"CLÉ_FAUSSE": 1, "假密钥": 2})
    text = stats.render(s)
    assert_clean(text)
    lines = text.splitlines()
    assert "  Secret types found: 假密钥 2, CLÉ_FAUSSE 1" in lines
    assert "    agénte-ü (agent hooks): 2 events, 0 blocked, 1 replaced" in lines
    assert "    代理 (shield (wrapped MCP servers)): 1 events, 0 blocked, 0 replaced" in lines
