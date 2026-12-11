"""Error branches that decide a verdict, pinned one by one.

Each case forces an unexpected failure inside a check and asserts that the outcome is a refusal (or, for the
self-check command, a failing exit code), never a silent allow. Everything is invented; nothing is run or sent.
"""
import io
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

import pytest

import zn_gate._result_screen as rs
import zn_gate.destructive as destructive
import importlib

from zn_gate import cli

guard = importlib.import_module("zn_gate.guard")
from zn_gate.destructive import check_command


def _boom(*_args, **_kwargs):
    raise RuntimeError("forced failure")


# destructive.py: _analyze_line, "the line was not fully read, so it is refused, never allowed"

@pytest.mark.parametrize("exc", [RuntimeError("forced"), ValueError("forced"), KeyError("forced")])
def test_any_failure_while_reading_a_command_line_refuses_it(monkeypatch, exc):
    def fail(*_a, **_k):
        raise exc

    monkeypatch.setattr(destructive, "_analyze", fail)
    r = check_command("echo hello")
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"


def test_the_line_is_read_normally_again_after_a_failed_reading(monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(destructive, "_analyze", _boom)
        assert check_command("echo hello").verdict == "block"
    assert check_command("echo hello").verdict == "allow"


def test_a_printed_program_that_is_too_long_to_read_is_refused(monkeypatch):
    def too_long(*_a, **_k):
        raise destructive._PrintedTooLong()

    monkeypatch.setattr(destructive, "_printed_text", too_long)
    r = check_command("echo hello | sh")
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"


# _result_screen.py: a check that cannot run counts as "refuse this result" (rule type:unscannable)

def test_unreadable_abc_registry_treats_the_object_as_a_mapping(monkeypatch):
    monkeypatch.setattr(rs.abc, "_get_dump", _boom)
    assert rs._is_mapping(object()) is True


def test_failing_accessor_scan_reports_unread_accessors(monkeypatch):
    monkeypatch.setattr(rs, "_class_accessors", _boom)
    assert rs.unread_accessors(object()) is True


def test_failing_text_form_scan_reports_a_custom_text_form(monkeypatch):
    monkeypatch.setattr(rs, "_class_defines_text", _boom)
    assert rs.custom_text_form(object()) is True


def test_failing_reading_hook_scan_reports_an_override(monkeypatch):
    class Text(str):
        pass

    monkeypatch.setattr(rs, "_class_overrides_reading", _boom)
    assert rs.overrides_builtin_reading(Text("plain")) is True


# guard.py: masking a tool result

def test_a_secret_scan_that_fails_after_masking_blocks_the_result(monkeypatch):
    monkeypatch.setattr(guard, "_has_secret", _boom)
    value, blocked = guard._mask_value({"note": "plain text"})
    assert blocked is not None
    assert blocked.verdict == "block"
    assert blocked.rule == "secret:unmaskable"
    assert value == {"note": "plain text"}


def test_a_failing_scan_counts_as_a_secret_that_was_hidden(monkeypatch):
    monkeypatch.setattr(guard, "_has_secret", _boom)
    assert guard._secret_masked({"a": 1}, {"a": 2}) is True


def test_an_unchanged_value_never_counts_as_masked(monkeypatch):
    monkeypatch.setattr(guard, "_has_secret", _boom)
    same = {"a": 1}
    assert guard._secret_masked(same, same) is False


def test_a_class_whose_mro_cannot_be_read_is_not_a_framework_context(monkeypatch):
    class Unreadable:
        def __get__(self, *_a):
            raise TypeError("forced")

    monkeypatch.setattr(guard, "_TYPE_MRO", Unreadable())
    # Not a context means it is read and checked like any other value (nothing is skipped).
    assert guard._is_framework_context(object()) is False


# cli.py: the self-check must fail, not pass, when it cannot run

def test_check_command_fails_when_the_guard_cannot_run():
    out, err = io.StringIO(), io.StringIO()
    with mock.patch.object(cli, "_guarded_reader", _boom), mock.patch("sys.argv", ["zn-gate", "check"]), \
            redirect_stdout(out), redirect_stderr(err):
        code = cli.main()
    text = out.getvalue() + err.getvalue()
    assert code != 0, text
    assert "FAIL  the check could not run: RuntimeError" in text
    assert not any(line.startswith("OK:") for line in text.splitlines())
