"""Shared vectors with the npm package (test/safe_read_win_path_vectors.test.js): the same file is run through the safe
read (_safe_io.py), the Windows spelling helpers (win_path.py) and the containment check (_paths.py). Special files
(pipes, devices, link loops) are made inside a temporary folder only; nothing outside it is read."""

import errno
import json
import ntpath
import os
import posixpath
import types
from pathlib import Path

import pytest

from zn_gate import _paths
from zn_gate._safe_io import NotRegularFileError, open_regular
from zn_gate.win_path import drop_streams_and_dots, normalize_win32_spelling

_V = json.loads(
    (Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "safe_read_win_path_vectors.json").read_text(encoding="utf-8")
)
_POSIX = os.name == "posix"
_ROOT = _POSIX and os.getuid() == 0


def _decide(path):
    try:
        with open_regular(path) as f:
            return "ok", None, f.read()
    except NotRegularFileError:
        return "not_regular", "ENOTREG", None
    except IsADirectoryError:
        return "not_regular", "EISDIR", None
    except ValueError:
        return "invalid", "ValueError", None
    except OSError as err:
        name = errno.errorcode.get(err.errno, str(err.errno))
        return name, name, None


def _build(directory, v, made):
    p = os.path.join(directory, v["id"])
    kind, _, arg = v["make"].partition(":")
    if kind == "file":
        Path(p).write_bytes(bytes.fromhex(v["hex"]) if "hex" in v else v["content"].encode("utf-8"))
    elif kind == "sparse":
        with open(p, "wb") as f:
            f.truncate(v["size"])
    elif kind == "dir":
        os.mkdir(p)
    elif kind == "fifo":
        os.mkfifo(p)
    elif kind == "device":
        return arg
    elif kind == "link":
        os.symlink(arg if arg.startswith("/") else made[arg], p)
    elif kind == "chain":
        os.symlink(made[arg], p + ".1")
        os.symlink(p + ".1", p + ".2")
        os.symlink(p + ".2", p)
    elif kind == "loop_self":
        os.symlink(p, p)
    elif kind == "loop_pair":
        os.symlink(p + ".b", p)
        os.symlink(p, p + ".b")
    elif kind == "dangling":
        os.symlink(os.path.join(directory, "nowhere"), p)
    elif kind == "missing":
        pass
    elif kind == "empty_path":
        return ""
    elif kind == "toolong":
        return os.path.join(directory, "x" * 5000)
    elif kind == "nul":
        return p + "\0x"
    elif kind == "unreadable":
        Path(p).write_text("secret")
        os.chmod(p, 0)
    else:
        raise AssertionError(v["make"])
    return p


@pytest.mark.skipif(not _POSIX, reason="POSIX special files")
def test_safe_read_gives_the_shared_decisions(tmp_path):
    made = {}
    try:
        for v in _V["read"]:
            if v.get("skip_if_root") and _ROOT:
                continue
            made[v["id"]] = _build(str(tmp_path), v, made)
            decision, code, data = _decide(made[v["id"]])
            assert decision == v["decision"], (v["id"], decision, code)
            if "detail" in v:
                assert code == v["detail"]["python"], v["id"]
            if "content" in v:
                assert data.decode("utf-8", "replace") == v["content"], v["id"]
            if "size" in v:
                assert len(data) == v["size"], v["id"]
    finally:
        for v in _V["read"]:
            if v.get("skip_if_root") and v["id"] in made:
                os.chmod(made[v["id"]], 0o600)


@pytest.mark.parametrize("v", _V["win"], ids=lambda v: repr(v["in"]))
def test_win_spellings_give_the_shared_answers(v):
    got = normalize_win32_spelling(v["in"])
    ok = [v["norm"], v["unresolved"]]
    # python_after_doubled_prefix_fix is only ever the stricter answer (a mapped drive or an unresolved device).
    alt = v.get("python_after_doubled_prefix_fix")
    assert list(got) == ok or (alt is not None and list(got) == [alt["norm"], alt["unresolved"]]), (v["in"], got)
    assert drop_streams_and_dots(v["in"]) == v["drop"], v["in"]


@pytest.mark.parametrize("v", _V["rel"], ids=lambda v: repr(v["rel"]))
def test_outside_rel_gives_the_shared_answers(v, monkeypatch):
    for name, fake, key in (
        ("posix", types.SimpleNamespace(sep="/", altsep=None, path=posixpath), "posix"),
        ("win32", types.SimpleNamespace(sep="\\", altsep="/", path=ntpath), "win"),
    ):
        monkeypatch.setattr(_paths, "os", fake)
        assert _paths.outside_rel(v["rel"]) is v[key], (name, v["rel"])
