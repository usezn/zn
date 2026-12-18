"""Error raised by the command splitter in destructive.py when its scanner breaks its own contract."""
import pytest

from zn_gate import destructive
from zn_gate.destructive import _segments_of


def test_segments_of_rejects_dollars_list_shorter_than_words(monkeypatch):
    # The real scanner adds one dollars entry per word, so a stub that skips them is the only way to break the rule.
    def scan_without_marks(s, posix=False, dollars=None):
        return len(s), ["rm", "-rf", "/tmp/example"], None

    monkeypatch.setattr(destructive, "_scan_first", scan_without_marks)
    with pytest.raises(ValueError, match="^dollars list out of step with the words$"):
        _segments_of("rm -rf /tmp/example")


def test_segments_of_accepts_matching_dollars_list():
    segs, truncated = _segments_of("echo $HOME; ls /tmp/example")
    assert len(segs.dollars) == len(segs) == 2
    assert segs.dollars[0] is not None and len(segs.dollars[0]) == len(segs[0][0])
    assert segs.dollars[1] is None
    assert truncated is False
