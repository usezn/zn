"""Edge cases for validate_on_block and warn_ignored, the two helpers every integration uses."""

import logging
import warnings

import pytest

from zn_gate.guard import validate_on_block, warn_ignored
from zn_gate.rules import Assessment

MODES = ("raise", "return", "ignore")


def _blocked(rule="example:rule"):
    return Assessment(verdict="block", confidence=0.9, rule=rule, reason="Example reason.")


@pytest.mark.parametrize("mode", MODES)
def test_every_allowed_mode_is_returned_unchanged(mode):
    assert validate_on_block(mode, MODES) == mode


def test_a_single_allowed_mode_is_accepted():
    assert validate_on_block("raise", ("raise",)) == "raise"


def test_unknown_mode_error_lists_every_choice_in_order():
    with pytest.raises(ValueError) as excinfo:
        validate_on_block("rasie", MODES)
    assert str(excinfo.value) == "on_block must be one of 'raise', 'return', 'ignore'; got 'rasie'"


@pytest.mark.parametrize("mode", ["RAISE", "Raise", "Ignore", "rEtUrN"])
def test_modes_are_case_sensitive(mode):
    with pytest.raises(ValueError, match=r"^on_block must be one of 'raise', 'return', 'ignore'; got "):
        validate_on_block(mode, MODES)


@pytest.mark.parametrize("mode", [" raise", "raise ", "raise\n"])
def test_surrounding_whitespace_is_not_stripped(mode):
    with pytest.raises(ValueError) as excinfo:
        validate_on_block(mode, MODES)
    assert str(excinfo.value).endswith(f"got {mode!r}")


@pytest.mark.parametrize("value", [None, True, 1, b"raise", ["raise"]])
def test_non_string_values_are_rejected_with_their_repr(value):
    with pytest.raises(ValueError) as excinfo:
        validate_on_block(value, MODES)
    assert str(excinfo.value).endswith(f"got {value!r}")


def test_empty_allowed_tuple_rejects_everything():
    with pytest.raises(ValueError) as excinfo:
        validate_on_block("raise", ())
    assert str(excinfo.value) == "on_block must be one of ; got 'raise'"


def test_warn_ignored_logs_the_target_and_rule(caplog):
    caplog.set_level(logging.WARNING, logger="zn_gate")
    warn_ignored(_blocked("example:rule"), "example:target")
    records = [r for r in caplog.records if r.name == "zn_gate"]
    assert len(records) == 1
    assert records[0].levelno == logging.WARNING
    assert records[0].getMessage() == (
        "zn_gate: 'example:target' was blocked (rule example:rule), but on_block='ignore' let it through")


def test_warn_ignored_does_not_include_the_reason(caplog):
    caplog.set_level(logging.WARNING, logger="zn_gate")
    warn_ignored(_blocked(), "example:target")
    assert all("Example reason" not in r.getMessage() for r in caplog.records)


def test_warn_ignored_escapes_a_newline_in_the_target(caplog):
    caplog.set_level(logging.WARNING, logger="zn_gate")
    warn_ignored(_blocked(), "tool\nzn_gate: fake line")
    (record,) = [r for r in caplog.records if r.name == "zn_gate"]
    assert "\n" not in record.getMessage()
    assert "'tool\\nzn_gate: fake line'" in record.getMessage()


def test_warn_ignored_uses_logging_not_the_warnings_module(caplog):
    # Today the notice goes to the "zn_gate" logger only; no Python warning category is raised.
    caplog.set_level(logging.WARNING, logger="zn_gate")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        warn_ignored(_blocked(), "example:target")
    assert caught == []
    assert len([r for r in caplog.records if r.name == "zn_gate"]) == 1
