"""Tests for the small pure helpers in evidence_checkpoints."""

from __future__ import annotations

import base64
import datetime as dt
import os

import pytest

from zn_gate import evidence_checkpoints as ck


@pytest.fixture(autouse=True)
def _fake_home(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))


def test_format_utc_timestamp_epoch_zero():
    epoch = dt.datetime.fromtimestamp(0, tz=dt.timezone.utc)
    assert ck.format_utc_timestamp(epoch) == "1970-01-01T00:00:00Z"


def test_format_utc_timestamp_leap_day():
    value = dt.datetime(2024, 2, 29, 23, 59, 58, 999999, tzinfo=dt.timezone.utc)
    out = ck.format_utc_timestamp(value)
    assert out == "2024-02-29T23:59:58Z"
    assert ck.is_valid_utc_timestamp(out)


def test_format_utc_timestamp_naive_is_treated_as_utc():
    assert ck.format_utc_timestamp(dt.datetime(2000, 1, 2, 3, 4, 5)) == "2000-01-02T03:04:05Z"


def test_format_utc_timestamp_converts_offset_to_utc():
    plus_two = dt.timezone(dt.timedelta(hours=2))
    value = dt.datetime(2024, 3, 1, 1, 0, 0, tzinfo=plus_two)
    assert ck.format_utc_timestamp(value) == "2024-02-29T23:00:00Z"


def test_format_utc_timestamp_default_is_valid():
    assert ck.is_valid_utc_timestamp(ck.format_utc_timestamp())


def test_encode_canonical_pem_lines_and_width():
    der = bytes(range(100))
    pem = ck.encode_canonical_pem("PUBLIC KEY", der)
    lines = pem.split("\n")
    assert lines[0] == "-----BEGIN PUBLIC KEY-----"
    assert lines[-2] == "-----END PUBLIC KEY-----"
    assert lines[-1] == ""
    body = lines[1:-2]
    assert all(len(line) == 64 for line in body[:-1])
    assert 0 < len(body[-1]) <= 64
    assert base64.b64decode("".join(body)) == der


def test_encode_canonical_pem_round_trips():
    der = b"\x00fake-der-bytes\xff" * 5
    pem = ck.encode_canonical_pem("PUBLIC KEY", der)
    assert ck.decode_canonical_pem(pem, "PUBLIC KEY", len(der)) == der


def test_default_key_dir_ends_with_keys(tmp_path):
    zn_dir = tmp_path / ".zn"
    out = ck.default_key_dir(zn_dir)
    assert out == os.path.join(str(zn_dir), "keys")
    assert ck.default_key_dir(str(zn_dir)) == out


def test_default_sidecar_path_sits_next_to_ledger(tmp_path):
    ledger = tmp_path / "evidence" / "evidence.jsonl"
    out = ck.default_sidecar_path(ledger)
    assert os.path.basename(out) == ck.SIDECAR_NAME == "evidence.checkpoints.jsonl"
    assert os.path.dirname(out) == str(ledger.parent)


def _touch(key_dir, names):
    for name in names:
        (key_dir / name).write_text("fake\n", encoding="utf-8")


def test_has_helpers_false_on_empty_dir(tmp_path):
    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    assert ck.has_any_active_key_file(str(key_dir)) is False
    assert ck.has_all_active_key_files(str(key_dir)) is False
    assert ck.has_all_active_pub_files(str(key_dir)) is False


def test_has_helpers_true_once_all_files_exist(tmp_path):
    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    _touch(key_dir, ck.KEY_FILES.values())
    assert ck.has_any_active_key_file(str(key_dir)) is True
    assert ck.has_all_active_key_files(str(key_dir)) is True
    assert ck.has_all_active_pub_files(str(key_dir)) is True


def test_has_helpers_with_only_public_files(tmp_path):
    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    _touch(key_dir, [ck.KEY_FILES["ed_pub"], ck.KEY_FILES["mldsa_pub"]])
    assert ck.has_any_active_key_file(str(key_dir)) is True
    assert ck.has_all_active_key_files(str(key_dir)) is False
    assert ck.has_all_active_pub_files(str(key_dir)) is True


def test_has_helpers_ignore_pending_files(tmp_path):
    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    _touch(key_dir, ck.PENDING_FILES.values())
    assert ck.has_any_active_key_file(str(key_dir)) is False
    assert ck.has_all_active_key_files(str(key_dir)) is False
    assert ck.has_all_active_pub_files(str(key_dir)) is False
