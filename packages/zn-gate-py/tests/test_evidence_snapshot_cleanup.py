"""
ledger_snapshot copies the log into a new private folder and must remove that folder when the
with block exits, both normally and when the block raises. Only temporary folders and a fake log.
"""

import os

import pytest

from zn_gate import evidence_timesketch as ts


def _fake_log(tmp_path):
    p = tmp_path / "evidence.jsonl"
    p.write_bytes(b'{"verdict": "allow", "tool_name": "example_tool"}\n')
    return p


@pytest.fixture(params=["tmp_dir", "default"])
def snapshot_args(request, tmp_path):
    """Runs each case with an explicit tmp_dir and with the default folder next to the log."""
    p = _fake_log(tmp_path)
    if request.param == "tmp_dir":
        work = tmp_path / "work"
        work.mkdir()
        return str(p), {"tmp_dir": str(work)}
    return str(p), {}


def test_copy_removed_when_block_exits(snapshot_args):
    log, kwargs = snapshot_args
    with ts.ledger_snapshot(log, **kwargs) as snapshot:
        assert snapshot != log
        assert os.path.isfile(snapshot)
        with open(snapshot, "rb") as f:
            assert b"example_tool" in f.read()
        work_dir = os.path.dirname(snapshot)
    assert not os.path.exists(snapshot)
    assert not os.path.exists(work_dir)
    assert os.path.isfile(log)


def test_copy_removed_when_block_raises(snapshot_args):
    log, kwargs = snapshot_args
    seen = {}

    class Boom(Exception):
        pass

    with pytest.raises(Boom):
        with ts.ledger_snapshot(log, **kwargs) as snapshot:
            seen["snapshot"] = snapshot
            seen["work_dir"] = os.path.dirname(snapshot)
            assert os.path.isfile(snapshot)
            raise Boom("raised inside the block")
    assert not os.path.exists(seen["snapshot"])
    assert not os.path.exists(seen["work_dir"])
    assert os.path.isfile(log)
