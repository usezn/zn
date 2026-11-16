"""ZN_VERBOSE values with a fake environment mapping, and the default that reads
os.environ when no mapping is given."""

import pytest

from zn_gate.verbose import is_verbose


@pytest.mark.parametrize("value", ["", "0", "true", "TRUE", "True", "yes", "on", "01", " 1", "1 ", "2"])
def test_zn_verbose_values_other_than_one_are_off(value):
    assert is_verbose({"ZN_VERBOSE": value}) is False


def test_zn_verbose_one_is_on():
    assert is_verbose({"ZN_VERBOSE": "1"}) is True


def test_unset_and_empty_mapping_is_off():
    assert is_verbose({}) is False
    assert is_verbose({"OTHER": "1"}) is False


def test_empty_debug_with_zn_verbose_unset_is_off():
    assert is_verbose({"DEBUG": ""}) is False


def test_zn_verbose_off_does_not_hide_debug_naming_zn():
    assert is_verbose({"ZN_VERBOSE": "0", "DEBUG": "zn"}) is True
    assert is_verbose({"ZN_VERBOSE": "", "DEBUG": "zn-gate:*"}) is True


def test_zn_verbose_one_wins_over_unrelated_debug():
    assert is_verbose({"ZN_VERBOSE": "1", "DEBUG": "express:*"}) is True


def test_explicit_empty_mapping_ignores_real_environment(monkeypatch):
    monkeypatch.setenv("ZN_VERBOSE", "1")
    assert is_verbose({}) is False


def test_default_reads_real_environment_unset(monkeypatch):
    monkeypatch.delenv("ZN_VERBOSE", raising=False)
    monkeypatch.delenv("DEBUG", raising=False)
    assert is_verbose() is False


@pytest.mark.parametrize("value,expected", [("1", True), ("0", False), ("", False), ("true", False)])
def test_default_reads_real_zn_verbose(monkeypatch, value, expected):
    monkeypatch.delenv("DEBUG", raising=False)
    monkeypatch.setenv("ZN_VERBOSE", value)
    assert is_verbose() is expected


def test_default_reads_real_debug(monkeypatch):
    monkeypatch.delenv("ZN_VERBOSE", raising=False)
    monkeypatch.setenv("DEBUG", "zn:*")
    assert is_verbose() is True
    monkeypatch.setenv("DEBUG", "*")
    assert is_verbose() is False
