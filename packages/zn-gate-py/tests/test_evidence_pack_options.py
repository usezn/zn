"""validate_pack_options: the default options, the format spelling, and the one-line
message for an unsupported format. Pure function, invented values only."""
from zn_gate.evidence_pack import validate_pack_options


def test_default_options():
    options, problem = validate_pack_options()
    assert problem is None
    assert options == {"since": None, "until": None, "format": "jsonl"}


def test_explicit_none_values_give_the_default():
    options, problem = validate_pack_options(None, None, None)
    assert problem is None
    assert options == {"since": None, "until": None, "format": "jsonl"}


def test_ocsf_upper_case_is_accepted_and_lowered():
    options, problem = validate_pack_options(None, None, "OCSF")
    assert problem is None
    assert options == {"since": None, "until": None, "format": "ocsf"}


def test_unsupported_format_gives_one_line_message():
    options, problem = validate_pack_options(None, None, "csv")
    assert options is None
    assert problem == 'zn-gate: evidence pack supports --format jsonl or ocsf (got "csv").'
    assert "\n" not in problem
    assert "jsonl" in problem and "ocsf" in problem


def test_format_control_characters_are_shown_as_question_marks():
    options, problem = validate_pack_options(None, None, "x\ny\tz\x1b")
    assert options is None
    assert problem == 'zn-gate: evidence pack supports --format jsonl or ocsf (got "x?y?z?").'
    assert "\n" not in problem and "\x1b" not in problem


def test_long_format_is_cut_to_40_characters():
    options, problem = validate_pack_options(None, None, "\x07" + "a" * 60)
    assert options is None
    shown = "?" + "a" * 39
    assert problem == f'zn-gate: evidence pack supports --format jsonl or ocsf (got "{shown}").'
