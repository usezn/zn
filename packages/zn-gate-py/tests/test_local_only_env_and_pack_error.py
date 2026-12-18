"""ZN_LOCAL_ONLY parsing in local_only_env and the PackReadError exception type."""
import logging

import pytest

from zn_gate import client
from zn_gate.client import local_only_env
from zn_gate.evidence_pack import PackReadError


@pytest.fixture(autouse=True)
def _fresh_warned_set():
    client._LOCAL_ONLY_WARNED.clear()
    yield
    client._LOCAL_ONLY_WARNED.clear()


def test_unset_is_off(monkeypatch):
    monkeypatch.delenv("ZN_LOCAL_ONLY", raising=False)
    assert local_only_env() is False


@pytest.mark.parametrize("value", ["", "0", "false", "FALSE", "no", "No", "off", "OFF", "  off  "])
def test_off_values(monkeypatch, value):
    monkeypatch.setenv("ZN_LOCAL_ONLY", value)
    assert local_only_env() is False


@pytest.mark.parametrize("value", ["1", "true", "True", "TRUE", "yes", "YES", "on", "On", " on "])
def test_on_values_any_case(monkeypatch, value):
    monkeypatch.setenv("ZN_LOCAL_ONLY", value)
    assert local_only_env() is True


def test_on_values_do_not_warn(monkeypatch, caplog):
    monkeypatch.setenv("ZN_LOCAL_ONLY", "yes")
    with caplog.at_level(logging.WARNING, logger="zn_gate"):
        assert local_only_env() is True
    assert caplog.records == []


def test_unknown_value_is_on_and_warns_once(monkeypatch, caplog):
    monkeypatch.setenv("ZN_LOCAL_ONLY", "maybe")
    with caplog.at_level(logging.WARNING, logger="zn_gate"):
        assert local_only_env() is True
        assert local_only_env() is True
    warnings = [r for r in caplog.records if r.name == "zn_gate" and r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "ZN_LOCAL_ONLY" in warnings[0].getMessage()


def test_pack_read_error_is_exception_with_message():
    assert issubclass(PackReadError, Exception)
    err = PackReadError("cannot read the log at /tmp/example/audit.log")
    assert str(err) == "cannot read the log at /tmp/example/audit.log"
    with pytest.raises(PackReadError, match="cannot read the log"):
        raise err
