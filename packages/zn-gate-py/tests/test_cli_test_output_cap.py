"""zn-gate test caps and wraps the redacted echo. The cut is made on the text
that is already redacted, so no part of a secret is shown. Invented values only."""

import argparse
import re

import pytest

from zn_gate import cli

FAKE_AWS = "AKIA" + "ZNTESTFAKE" + "000000"
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _run(capsys, text, columns=None, monkeypatch=None):
    if monkeypatch is not None and columns is not None:
        monkeypatch.setenv("COLUMNS", str(columns))
    cli.cmd_test(argparse.Namespace(text=text, json=False))
    return capsys.readouterr().out


def _long(n, secret_at):
    filler = "word " * (n // 5)
    if secret_at == "middle":
        half = filler[: n // 2]
        return half + f" key {FAKE_AWS} " + filler[n // 2:]
    return filler + f" key {FAKE_AWS}"


@pytest.mark.parametrize("n", [300, 5000])
@pytest.mark.parametrize("where", ["middle", "end"])
def test_echo_is_bounded_and_has_no_secret(capsys, monkeypatch, n, where):
    out = _run(capsys, _long(n, where), 80, monkeypatch)
    assert FAKE_AWS not in out
    assert "DLP Alert:" in out
    flat = re.sub(r"\s+", " ", out)
    assert "more characters)" in flat
    assert len(out) < 800
    m = re.search(r"\((\d+) more characters\)", flat)
    assert m and int(m.group(1)) > 0


def test_short_text_is_not_cut(capsys, monkeypatch):
    out = _run(capsys, f"key {FAKE_AWS}", 80, monkeypatch)
    assert "more characters" not in out
    assert "[REDACTED_AWS_KEY]" in out


@pytest.mark.parametrize("columns", [40, 80, 200])
def test_lines_fit_width_and_are_indented(capsys, monkeypatch, columns):
    out = _run(capsys, _long(5000, "middle"), columns, monkeypatch)
    lines = out.splitlines()
    start = next(i for i, l in enumerate(lines) if "DLP Alert:" in l)
    for line in lines[start:start + 3] if columns == 200 else lines[start:-2]:
        assert len(ANSI.sub("", line)) <= columns
    cont = [l for l in lines[start + 1:] if l.startswith(" ")]
    if columns < 200:
        assert cont
    for l in cont:
        assert l.startswith(" " * 12)


def test_reason_wraps_with_indent(capsys, monkeypatch):
    monkeypatch.setenv("COLUMNS", "40")
    monkeypatch.setattr(cli, "evaluate", lambda text: type("A", (), {
        "allowed": False, "verdict": "block", "rule": "r", "reason": "a long reason " * 8,
        "advisory": None, "confidence": 0.9, "engine": "e", "rules_version": "1"})())
    cli.cmd_test(argparse.Namespace(text="hello", json=False))
    lines = capsys.readouterr().out.splitlines()
    i = next(i for i, l in enumerate(lines) if l.startswith("Reason:"))
    assert lines[i + 1].startswith(" " * 12)
    assert all(len(l) <= 40 for l in lines[i:i + 5])


def test_no_color_and_pipe_use_default_width(capsys, monkeypatch):
    monkeypatch.delenv("COLUMNS", raising=False)
    monkeypatch.setenv("NO_COLOR", "1")
    out = _run(capsys, _long(5000, "end"))
    assert "\x1b[" not in out
    assert FAKE_AWS not in out
    lines = out.splitlines()
    start = next(i for i, l in enumerate(lines) if "DLP Alert:" in l)
    assert all(len(l) <= 80 for l in lines[start:-2])


def test_json_output_unchanged_shape(capsys):
    import json
    cli.cmd_test(argparse.Namespace(text=_long(300, "end"), json=True))
    data = json.loads(capsys.readouterr().out)
    assert data["secrets_detected"] == 1
    assert FAKE_AWS not in data["redacted_preview"]
