"""Shared key folders, a linked pack folder and a pipe at the stats file (temporary folders only).

- load_trusted_key_map refuses a key folder, a zn folder or a public key file that another account owns or can write to.
- write_evidence_pack refuses a link at --out before it changes the mode of anything.
- stats.load / stats.state refuse a named pipe at stats.json instead of blocking.
"""

from __future__ import annotations

import json
import os
import stat
import threading

import pytest

from zn_gate import evidence, evidence_checkpoints as ck, stats
from zn_gate.evidence_pack import write_evidence_pack

POSIX = os.name == "posix" and hasattr(os, "geteuid")
posix_only = pytest.mark.skipif(not POSIX, reason="POSIX owner and mode")


def _key_dir(tmp_path, mode=0o700):
    zn = tmp_path / "zn"
    zn.mkdir(mode=0o700)
    os.chmod(zn, 0o700)
    keys = zn / "keys"
    keys.mkdir()
    os.chmod(keys, mode)
    return zn, keys


@posix_only
def test_private_key_folder_is_accepted(tmp_path):
    zn, keys = _key_dir(tmp_path)
    assert ck.load_trusted_key_map(str(keys), str(zn)) == {}


@posix_only
@pytest.mark.parametrize("mode", [0o720, 0o702, 0o777])
def test_group_or_world_writable_key_folder_is_refused(tmp_path, mode):
    _, keys = _key_dir(tmp_path, mode)
    with pytest.raises(ValueError) as e:
        ck.load_trusted_key_map(str(keys))
    assert "other users can write to it" in str(e.value)
    assert f"chmod go-w {keys}" in str(e.value)


@posix_only
def test_readable_by_others_but_not_writable_is_accepted(tmp_path):
    zn, keys = _key_dir(tmp_path, 0o755)
    assert ck.load_trusted_key_map(str(keys), str(zn)) == {}


@posix_only
def test_writable_zn_folder_is_refused_when_its_default_keys_are_used(tmp_path):
    zn, keys = _key_dir(tmp_path)
    os.chmod(zn, 0o777)
    with pytest.raises(ValueError, match="other users can write"):
        ck.load_trusted_key_map(str(keys), str(zn))
    # A key folder named on the command line does not depend on its parent.
    assert ck.load_trusted_key_map(str(keys)) == {}


@posix_only
def test_linked_zn_folder_is_refused(tmp_path):
    zn, keys = _key_dir(tmp_path)
    link = tmp_path / "zn-link"
    os.symlink(zn, link)
    with pytest.raises(ValueError, match="symlink zn folder"):
        ck.load_trusted_key_map(str(keys), str(link))


@posix_only
def test_key_folder_owned_by_another_user_is_refused(tmp_path, monkeypatch):
    _, keys = _key_dir(tmp_path)
    real = os.geteuid()
    monkeypatch.setattr(ck.os, "geteuid", lambda: real + 1)
    with pytest.raises(ValueError) as e:
        ck.load_trusted_key_map(str(keys))
    assert "belongs to another user" in str(e.value)
    assert "sudo chown -R" in str(e.value)


@posix_only
def test_writable_trusted_folders_are_refused(tmp_path):
    _, keys = _key_dir(tmp_path)
    trusted = keys / "trusted"
    trusted.mkdir()
    os.chmod(trusted, 0o770)
    with pytest.raises(ValueError, match="other users can write"):
        ck.load_trusted_key_map(str(keys))
    os.chmod(trusted, 0o700)
    sub = trusted / "abc"
    sub.mkdir()
    os.chmod(sub, 0o777)
    with pytest.raises(ValueError, match=f"key folder {sub}"):
        ck.load_trusted_key_map(str(keys))


@posix_only
def test_writable_public_key_files_are_refused_before_they_are_read(tmp_path):
    _, keys = _key_dir(tmp_path)
    for name in (ck.KEY_FILES["ed_pub"], ck.KEY_FILES["mldsa_pub"]):
        p = keys / name
        p.write_text("not a key")
        os.chmod(p, 0o666)
    with pytest.raises(ValueError) as e:
        ck.load_trusted_key_map(str(keys))
    assert "Refused key file" in str(e.value) and "chmod go-w" in str(e.value)


@posix_only
def test_fix_command_quotes_the_path(tmp_path):
    zn = tmp_path / "my keys's"
    zn.mkdir()
    os.chmod(zn, 0o777)
    with pytest.raises(ValueError) as e:
        ck.refuse_shared_key_path(str(zn))
    assert "chmod go-w '" in str(e.value)


def test_windows_skips_the_posix_check(tmp_path, monkeypatch):
    monkeypatch.setattr(ck, "_is_windows", lambda: True)
    folder = tmp_path / "open"
    folder.mkdir()
    os.chmod(folder, 0o777)
    ck.refuse_shared_key_path(str(folder))  # no error


# ---------- pack --out link ----------


@pytest.fixture
def small_log(tmp_path):
    log = str(tmp_path / "evidence.jsonl")
    evidence.log_evidence({"agent": "test", "action": "tool_call", "verdict": "allow", "payload": "x"}, file_path=log)
    return log


@pytest.mark.skipif(not hasattr(os, "symlink"), reason="symlinks")
def test_pack_out_link_is_refused_before_any_chmod(tmp_path, small_log):
    target = tmp_path / "somewhere"
    target.mkdir()
    os.chmod(target, 0o755)
    link = tmp_path / "out-link"
    try:
        os.symlink(target, link, target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not available")
    with pytest.raises(OSError) as e:
        write_evidence_pack(small_log, str(link), generator="test")
    assert "is a link or not a folder" in str(e.value)
    assert getattr(e.value, "pack_started", None) is False
    assert os.listdir(target) == []
    if POSIX:
        assert stat.S_IMODE(os.stat(target).st_mode) == 0o755
    assert os.path.islink(link)


def test_pack_out_file_is_refused(tmp_path, small_log):
    f = tmp_path / "a-file"
    f.write_text("keep")
    with pytest.raises(OSError, match="is a link or not a folder"):
        write_evidence_pack(small_log, str(f), generator="test")
    assert f.read_text() == "keep"


# ---------- stats.json as a pipe ----------


def _run_with_timeout(fn, seconds=10):
    out = {}

    def target():
        out["value"] = fn()

    t = threading.Thread(target=target, daemon=True)
    t.start()
    t.join(seconds)
    assert not t.is_alive(), "reading the stats file blocked"
    return out["value"]


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="named pipes")
def test_stats_fifo_does_not_block(tmp_path, monkeypatch):
    fifo = tmp_path / "stats.json"
    os.mkfifo(fifo)
    monkeypatch.setenv("ZN_HOME", str(tmp_path))
    assert _run_with_timeout(stats.load) == {"version": 1, "days": {}, "events": {}}
    assert _run_with_timeout(stats.state) == "damaged"
    assert _run_with_timeout(lambda: stats.summary(days=7))["days"] == 7


def test_stats_regular_file_still_reads(tmp_path):
    p = tmp_path / "stats.json"
    p.write_text(json.dumps({"version": 1, "days": {"2026-12-01": {}}, "events": {}}), encoding="utf-8")
    assert stats.state(str(p)) == "ok"
    assert stats.load(str(p))["days"] == {"2026-12-01": {}}


def test_stats_invalid_utf8_is_damaged(tmp_path):
    p = tmp_path / "stats.json"
    p.write_bytes(b"\xff\xfe{")
    assert stats.state(str(p)) == "damaged"
    assert stats.load(str(p))["days"] == {}
