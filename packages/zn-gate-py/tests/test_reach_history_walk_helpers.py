"""_walk, _strings, _lstat and _types of zn_gate.reach_history, on a temporary tree with fake values only."""
import os

import pytest

from zn_gate import reach_history as rh
from zn_gate.reach_history import AGENTS, MAX_DEPTH, _lstat, _strings, _types, _walk

AGENT = AGENTS[0]

needs_symlink = pytest.mark.skipif(not hasattr(os, "symlink"), reason="symlinks not available")


@pytest.fixture
def home(tmp_path):
    h = tmp_path / "home"
    h.mkdir()
    return str(h)


def touch(path, text="{}\n"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def walk(root, home, ext=".jsonl", depth=0):
    out, skipped = [], []
    _walk(root, ext, depth, out, skipped, AGENT, home, rh.MAX_FILES)
    return out, skipped


# _walk

def test_only_files_with_the_extension_are_collected(home):
    root = os.path.join(home, "projects")
    keep = touch(os.path.join(root, "a.jsonl"))
    touch(os.path.join(root, "notes.txt"))
    touch(os.path.join(root, "b.json"))
    touch(os.path.join(root, "c.jsonl.bak"))
    out, skipped = walk(root, home)
    assert [f["abs"] for f in out] == [keep]
    assert skipped == []


def test_each_entry_has_path_size_and_mtime(home):
    root = os.path.join(home, "projects")
    path = touch(os.path.join(root, "a.jsonl"), "0123456789")
    out, _ = walk(root, home)
    assert out[0]["abs"] == path
    assert out[0]["size"] == 10
    assert out[0]["mtime"] == pytest.approx(os.lstat(path).st_mtime_ns / 1e6)


def test_nested_folders_are_walked_in_name_order(home):
    root = os.path.join(home, "projects")
    b = touch(os.path.join(root, "b", "x.jsonl"))
    a = touch(os.path.join(root, "a", "deep", "y.jsonl"))
    top = touch(os.path.join(root, "c.jsonl"))
    out, _ = walk(root, home)
    assert [f["abs"] for f in out] == [a, b, top]


def test_a_folder_at_the_depth_limit_is_still_walked(home):
    root = os.path.join(home, "projects")
    parts = ["d%d" % i for i in range(MAX_DEPTH)]
    deepest = touch(os.path.join(root, *parts, "s.jsonl"))
    out, skipped = walk(root, home)
    assert [f["abs"] for f in out] == [deepest]
    assert skipped == []


def test_a_folder_below_the_depth_limit_is_skipped_and_listed(home):
    root = os.path.join(home, "projects")
    parts = ["d%d" % i for i in range(MAX_DEPTH + 1)]
    touch(os.path.join(root, *parts, "s.jsonl"))
    shallow = touch(os.path.join(root, "top.jsonl"))
    out, skipped = walk(root, home)
    assert [f["abs"] for f in out] == [shallow]
    assert skipped == [{
        "agent": AGENT["id"],
        "file": "~/projects/" + "/".join(parts),
        "reason": "too-deep",
        "limit": MAX_DEPTH,
    }]


def test_a_start_depth_past_the_limit_skips_the_folder_itself(home):
    root = os.path.join(home, "projects")
    touch(os.path.join(root, "a.jsonl"))
    out, skipped = walk(root, home, depth=MAX_DEPTH + 1)
    assert out == []
    assert [s["reason"] for s in skipped] == ["too-deep"]
    assert skipped[0]["file"] == "~/projects"


def test_a_full_list_stops_the_walk_and_is_listed(home, monkeypatch):
    monkeypatch.setattr(rh, "MAX_FILES", 2)
    root = os.path.join(home, "projects")
    for name in ("a", "b", "c"):
        touch(os.path.join(root, name + ".jsonl"))
    out, skipped = walk(root, home)
    assert [os.path.basename(f["abs"]) for f in out] == ["a.jsonl", "b.jsonl"]
    assert skipped == [{"agent": AGENT["id"], "file": "~/projects", "reason": "too-many-files", "limit": 2}]


def test_a_missing_folder_adds_nothing(home):
    out, skipped = walk(os.path.join(home, "no-such-folder"), home)
    assert out == []
    assert skipped == []


def test_a_file_given_as_the_folder_adds_nothing(home):
    path = touch(os.path.join(home, "file.jsonl"))
    out, skipped = walk(path, home)
    assert out == []
    assert skipped == []


@needs_symlink
def test_links_are_not_followed_and_are_listed(home, tmp_path):
    root = os.path.join(home, "projects")
    real = touch(os.path.join(root, "real.jsonl"))
    outside = tmp_path / "outside"
    outside.mkdir()
    touch(str(outside / "kept.jsonl"))
    try:
        os.symlink(str(outside), os.path.join(root, "linked-dir"))
        os.symlink(real, os.path.join(root, "linked-file.jsonl"))
    except (OSError, NotImplementedError):
        pytest.skip("cannot create symlinks here")
    out, skipped = walk(root, home)
    assert [f["abs"] for f in out] == [real]
    assert [(s["file"], s["reason"]) for s in skipped] == [
        ("~/projects/linked-dir", "symlink"),
        ("~/projects/linked-file.jsonl", "symlink"),
    ]


# _strings

def test_strings_of_eight_characters_or_more_are_kept():
    assert _strings(["short", "exactly8", "a longer string"], []) == ["a longer string", "exactly8"]


def test_dict_keys_are_not_collected():
    assert _strings({"a key that is long": "value-is-long"}, []) == ["value-is-long"]


def test_nested_lists_and_dicts_are_walked():
    value = {"message": {"content": [{"type": "text", "text": "hello from example.com"},
                                     ["deeper list value", {"x": "deepest value here"}]]},
             "n": 12345678, "ok": True, "none": None}
    assert sorted(_strings(value, [])) == ["deeper list value", "deepest value here", "hello from example.com"]


def test_numbers_booleans_and_null_are_ignored():
    assert _strings([123456789, 1.5, True, None], []) == []


def test_a_plain_string_value_is_returned():
    assert _strings("standalone value", []) == ["standalone value"]


def test_strings_are_appended_to_the_given_list():
    out = ["already here"]
    result = _strings(["new value!"], out)
    assert result is out
    assert out == ["already here", "new value!"]


def test_the_string_count_is_capped(monkeypatch):
    monkeypatch.setattr(rh, "MAX_STRINGS_PER_LINE", 3)
    out = _strings(["value-%02d" % i for i in range(10)], [])
    assert len(out) == 3


# _lstat

def test_lstat_of_a_missing_path_is_none(tmp_path):
    assert _lstat(str(tmp_path / "missing")) is None
    assert _lstat(str(tmp_path / "missing" / "below")) is None


def test_lstat_of_a_file_gives_its_stat(tmp_path):
    path = touch(str(tmp_path / "f.jsonl"), "abc")
    st = _lstat(path)
    assert st is not None
    assert st.st_size == 3


@needs_symlink
def test_lstat_does_not_follow_a_link(tmp_path):
    import stat
    target = touch(str(tmp_path / "target.jsonl"))
    link = str(tmp_path / "link.jsonl")
    try:
        os.symlink(target, link)
    except (OSError, NotImplementedError):
        pytest.skip("cannot create symlinks here")
    assert stat.S_ISLNK(_lstat(link).st_mode)
    os.remove(target)
    assert _lstat(link) is not None


# _types

def test_types_maps_the_quoted_credential_rule_to_secret():
    from zn_gate import rules
    assert _types()[rules.QUOTED_CREDENTIAL_RULE] == "SECRET"


def test_types_reads_the_type_from_the_rule_marker():
    assert _types()["secret:aws_access_key"] == "AWS_KEY"


def test_every_type_has_the_reported_shape():
    types = _types()
    assert types
    assert all(rh._TYPE_RE.match(t) for t in types.values())


def test_types_is_built_once_and_reused():
    assert _types() is _types()
