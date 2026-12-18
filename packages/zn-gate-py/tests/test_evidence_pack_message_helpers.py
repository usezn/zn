"""The two small helpers that shape evidence pack messages: _shown keeps a value printable and short, and
_os_error_code names an operating system error. Only invented values."""
import errno

from zn_gate.evidence_pack import _os_error_code, _shown


class TestShown:
    def test_plain_ascii_text_is_kept(self):
        assert _shown("records.jsonl") == "records.jsonl"

    def test_a_control_character_becomes_a_question_mark(self):
        assert _shown("a\x01b\nc\x7fd") == "a?b?c?d"

    def test_a_non_ascii_letter_becomes_a_question_mark(self):
        assert _shown("café über") == "caf? ?ber"

    def test_text_longer_than_40_characters_is_cut_to_40(self):
        value = "abcdefghij" * 5
        assert _shown(value) == value[:40]
        assert len(_shown(value)) == 40

    def test_text_of_exactly_40_characters_is_kept_whole(self):
        value = "z" * 40
        assert _shown(value) == value

    def test_the_cut_counts_replaced_characters(self):
        assert _shown("\x00" * 50) == "?" * 40

    def test_a_non_string_value_is_converted_with_str(self):
        assert _shown(12345) == "12345"
        assert _shown(None) == "None"
        assert _shown(["ev_test_0"]) == "['ev_test_0']"


class TestOsErrorCode:
    def test_a_known_errno_gives_its_symbolic_name(self):
        assert _os_error_code(OSError(errno.EACCES, "x")) == "EACCES"

    def test_another_known_errno_gives_its_name(self):
        assert _os_error_code(OSError(errno.ENOENT, "x")) == "ENOENT"

    def test_no_errno_gives_the_strerror_text(self):
        e = OSError()
        e.strerror = "invented failure"
        assert e.errno is None
        assert _os_error_code(e) == "invented failure"

    def test_no_errno_and_no_strerror_gives_str_of_the_error(self):
        e = OSError("disk at /tmp/example is gone")
        assert e.errno is None and e.strerror is None
        assert _os_error_code(e) == str(e) == "disk at /tmp/example is gone"
