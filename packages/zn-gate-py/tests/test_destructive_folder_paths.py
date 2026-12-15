"""Path edge cases for the folder chain in zn_gate.destructive: a trailing separator, a relative path and an empty path."""

from zn_gate import destructive as d


def _text(f):
    return d._folder_text(f, f.n)


def test_trailing_separator_names_the_same_folder(tmp_path):
    # _folder_of (and folderOf in the Node.js package) reads a backslash as a folder separator on every system,
    # so a Windows spelling of a path names the same folder; this pins that on purpose.
    base = tmp_path.as_posix()
    plain = d._folder_of(base + "/work")
    for word in (base + "/work/", base + "/work//", (base + "/work/").replace("/", "\\")):
        f = d._folder_of(word)
        assert isinstance(f, d._Folder)
        assert (f.kind, f.a, f.n, f.len) == (plain.kind, plain.a, plain.n, plain.len)
        assert _text(f) == base + "/work"


def test_trailing_separator_on_a_relative_word(tmp_path):
    cwd = d._folder_of(tmp_path.as_posix())
    plain = d._folder_rel(cwd, "sub")
    for word in ("sub/", "sub\\", "./sub/", "sub//"):
        f = d._folder_rel(cwd, word)
        assert (f.n, f.len) == (plain.n, plain.len)
        assert _text(f) == tmp_path.as_posix() + "/sub"
        assert f.up is cwd


def test_relative_path_follows_the_current_folder(tmp_path):
    cwd = d._folder_of(tmp_path.as_posix())
    f = d._folder_rel(cwd, "a/b")
    assert f.n == cwd.n + 2
    assert f.len == cwd.len + len("/a/b")
    assert _text(f) == tmp_path.as_posix() + "/a/b"
    assert d._folder_rel(cwd, "a/..") is cwd
    assert d._folder_rel(cwd, "..") is cwd.up


def test_relative_path_from_an_unknown_folder_stays_unknown():
    assert d._folder_rel(None, "sub") is None
    assert d._folder_rel(d._CWD_LOST, "sub") is d._CWD_LOST
    assert d._cd_target(["cd", "sub/"], None) is None


def test_relative_path_cannot_climb_above_the_root():
    cwd = d._folder_of("/opt/example/app")
    f = d._folder_rel(cwd, "../../../..")
    assert (f.kind, f.n) == ("root", 0)
    assert _text(f) == ""


def test_empty_relative_path_keeps_the_current_folder(tmp_path):
    cwd = d._folder_of(tmp_path.as_posix())
    assert d._folder_rel(cwd, "") is cwd
    assert d._folder_rel(cwd, "   ") is cwd
    assert d._cd_target(["cd", ""], cwd) is cwd


def test_empty_word_is_an_anchor_with_no_segments():
    # An empty word is an "other" anchor, never the root "/": a ".." above an "other" anchor is unknown (None),
    # which the callers treat as a folder they cannot place. folderOf in the Node.js package gives the same.
    for word in ("", "   "):
        f = d._folder_of(word)
        assert isinstance(f, d._Folder)
        assert (f.kind, f.a, f.n, f.len) == ("other", "/", 0, 1)
