"""The Python help says what `check` and `scan --code` really do."""
import io
import contextlib

import pytest

from zn_gate import cli


def _help(monkeypatch, *argv):
    out = io.StringIO()
    monkeypatch.setattr("sys.argv", ["zn-gate", *argv, "--help"])
    with contextlib.redirect_stdout(out), pytest.raises(SystemExit) as exc:
        cli.main()
    assert exc.value.code == 0
    return " ".join(out.getvalue().split())


def test_check_help_says_pass_or_fail_then_ok(monkeypatch):
    text = _help(monkeypatch, "check")
    assert "PASS or FAIL" in text
    assert "NOT OK" in text


def test_scan_code_help_says_what_is_added(monkeypatch):
    text = _help(monkeypatch, "scan")
    assert ".sh, .html, .go and .rs" in text
    assert ".js, .ts and .py files are always read" in text
