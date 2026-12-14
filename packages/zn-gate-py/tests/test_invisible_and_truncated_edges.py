"""Edge cases of the helpers behind the size:invisible block and the truncated-result
decision: invisible_block, too_invisible and truncated_blocks. Pure functions, fake strings only."""

import pytest

from zn_gate import rules as R
from zn_gate.rules import (
    INVISIBLE_BLOCK_REASON,
    MAX_INVISIBLE_CHARS,
    MAX_SCAN_CHARS,
    MAX_TOOL_RESULT_SCAN_CHARS,
    MIN_INVISIBLE_CHECK_CHARS,
    invisible_block,
    too_invisible,
    truncated_blocks,
)

ZERO_WIDTH_SPACE = "​"
ZERO_WIDTH_JOINER = "‍"
LEFT_TO_RIGHT_MARK = "‎"
RIGHT_TO_LEFT_MARK = "‏"
ARABIC_LETTER_MARK = "؜"
TAG_LATIN_A = chr(0xE0041)
VARIATION_SELECTOR_17 = chr(0xE0100)


@pytest.fixture(autouse=True)
def _no_truncation_flags(monkeypatch):
    for name in ("ZN_BLOCK_TRUNCATED", "ZN_ALLOW_TRUNCATED"):
        monkeypatch.delenv(name, raising=False)


# invisible_block


def test_invisible_block_returns_a_full_confidence_block():
    res = invisible_block()
    assert res.verdict == "block"
    assert res.confidence == 1.0
    assert res.rule == "size:invisible"
    assert res.reason == INVISIBLE_BLOCK_REASON == "Output is mostly invisible characters"
    assert res.allowed is False


def test_invisible_block_returns_a_new_object_each_call():
    first, second = invisible_block(), invisible_block()
    assert first is not second
    first.reason = "changed"
    assert invisible_block().reason == INVISIBLE_BLOCK_REASON


# too_invisible


@pytest.mark.parametrize("char", [
    ZERO_WIDTH_SPACE, ZERO_WIDTH_JOINER, LEFT_TO_RIGHT_MARK, RIGHT_TO_LEFT_MARK,
    ARABIC_LETTER_MARK, TAG_LATIN_A, VARIATION_SELECTOR_17,
])
def test_mostly_invisible_text_at_the_minimum_size_is_flagged(char):
    assert too_invisible([char * MIN_INVISIBLE_CHECK_CHARS]) is True


@pytest.mark.parametrize("char", [ZERO_WIDTH_SPACE, RIGHT_TO_LEFT_MARK, TAG_LATIN_A])
def test_mostly_invisible_text_below_the_minimum_size_is_not_flagged(char):
    assert too_invisible([char * (MIN_INVISIBLE_CHECK_CHARS - 1)]) is False


def test_plain_text_is_never_flagged():
    assert too_invisible(["hello from example.com " * 10000]) is False
    assert too_invisible([""]) is False
    assert too_invisible([]) is False


def test_exactly_half_invisible_is_not_flagged_but_more_than_half_is():
    half = MIN_INVISIBLE_CHECK_CHARS // 2
    assert too_invisible(["a" * half + ZERO_WIDTH_SPACE * half]) is False
    assert too_invisible(["a" * (half - 1) + ZERO_WIDTH_SPACE * (half + 1)]) is True


def test_more_than_the_absolute_cap_is_flagged_even_in_mostly_plain_text():
    text = "a" * (MAX_INVISIBLE_CHARS * 3) + ZERO_WIDTH_SPACE * (MAX_INVISIBLE_CHARS + 1)
    assert too_invisible([text]) is True
    at_cap = "a" * (MAX_INVISIBLE_CHARS * 3) + ZERO_WIDTH_SPACE * MAX_INVISIBLE_CHARS
    assert too_invisible([at_cap]) is False


def test_counts_add_up_across_strings_and_skip_non_strings():
    part = TAG_LATIN_A * (MIN_INVISIBLE_CHECK_CHARS // 4)
    assert too_invisible([part]) is False
    assert too_invisible([part, None, 7, part, b"bytes", part, part]) is True


def test_a_subdivision_flag_emoji_counts_as_one_invisible_character():
    # Black flag followed by the tag letters g b e n g and the cancel tag: 7 code points,
    # but a whole flag counts as a single invisible character, so flags alone are not flagged.
    flag = "\U0001F3F4" + "".join(chr(0xE0000 + ord(c)) for c in "gbeng") + chr(0xE007F)
    assert len(flag) == 7
    copies = MIN_INVISIBLE_CHECK_CHARS // len(flag) + 1
    assert too_invisible([flag * copies]) is False
    # The same tag letters without the leading black flag all count.
    loose_tags = flag[1:] * (MIN_INVISIBLE_CHECK_CHARS // 6 + 1)
    assert too_invisible([loose_tags]) is True


# truncated_blocks


def test_truncated_results_are_blocked_by_default():
    assert truncated_blocks() is True


def test_allow_truncated_opts_out():
    assert truncated_blocks(allow_truncated=True) is False


def test_block_truncated_wins_over_allow_truncated():
    assert truncated_blocks(block_truncated=True) is True
    assert truncated_blocks(block_truncated=True, allow_truncated=True) is True


def test_allow_truncated_environment_flag_opts_out(monkeypatch):
    monkeypatch.setenv("ZN_ALLOW_TRUNCATED", "1")
    assert truncated_blocks() is False


def test_block_truncated_environment_flag_wins_over_both_opt_outs(monkeypatch):
    monkeypatch.setenv("ZN_ALLOW_TRUNCATED", "1")
    monkeypatch.setenv("ZN_BLOCK_TRUNCATED", "1")
    assert truncated_blocks(allow_truncated=True) is True


@pytest.mark.parametrize("value", ["0", ""])
def test_off_values_of_the_allow_flag_keep_the_block(monkeypatch, value):
    monkeypatch.setenv("ZN_ALLOW_TRUNCATED", value)
    assert truncated_blocks() is True


# scan_windows on long text


def test_plain_text_within_the_tool_result_limit_is_not_marked_truncated():
    res = R.scan_windows("lorem ipsum dolor sit amet\n" * (MAX_SCAN_CHARS // 27 + 10))
    assert res.allowed is True
    assert res.truncated is False


def test_plain_text_longer_than_the_tool_result_limit_is_marked_truncated():
    text = "lorem ipsum dolor sit amet\n" * (MAX_TOOL_RESULT_SCAN_CHARS // 27 + 10)
    assert len(text) > MAX_TOOL_RESULT_SCAN_CHARS
    res = R.scan_windows(text)
    assert res.allowed is True
    assert res.truncated is True


def test_long_mostly_invisible_text_is_blocked_before_any_truncation():
    res = R.scan_windows(ZERO_WIDTH_SPACE * (MAX_TOOL_RESULT_SCAN_CHARS + 1))
    assert res.rule == "size:invisible"
    assert res.reason == INVISIBLE_BLOCK_REASON
