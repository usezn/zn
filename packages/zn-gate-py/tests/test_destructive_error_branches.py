"""Every limit and error branch of the destructive-command check that ends in a refusal, plus the decode helper's
"not a program" answers. A line that reaches a limit is refused with the rule destructive:too_many_commands (never
allowed), and a harmless line just under the same limit stays allowed. Fictitious text only; nothing is run."""
import pytest

from zn_gate import check_command
from zn_gate.destructive import _decode_encoded_command

OVERFLOW = "destructive:too_many_commands"
LETTERS = "{a,b,c,d,e,f,g,h,i,j,k,l,m,n,o,p,q,r,s,t,u,v,w,x,y,z}"


def _refused(cmd):
    r = check_command(cmd)
    assert r.verdict == "block"
    assert r.rule == OVERFLOW
    assert r.reason and "refused rather than guessed at" in r.reason


def test_brace_work_budget_of_one_line_is_refused():
    # 200 different brace words of 26 alternatives each spend more than the shared budget of the line.
    _refused("ls" + "".join(" " + LETTERS + str(i) for i in range(200)))


def test_brace_words_under_the_budget_stay_allowed():
    assert check_command("ls" + "".join(" " + LETTERS + str(i) for i in range(20))).verdict == "allow"


def test_too_many_brace_combinations_on_a_read_command_are_refused():
    _refused("rm -rf {a,b,c,d}{a,b,c,d}{a,b,c,d}{a,b,c,d} /tmp/x")


def test_too_many_brace_combinations_on_a_command_that_is_not_read_stay_allowed():
    assert check_command("echo {a,b,c,d}{a,b,c,d}{a,b,c,d}{a,b,c,d} /tmp/x").verdict == "allow"


def test_too_many_words_after_brace_expansion_on_a_read_command_are_refused():
    _refused("rm -rf /tmp/x" + " y" * 300 + " {a,b}")


def test_too_many_words_after_brace_expansion_on_a_command_that_is_not_read_stay_allowed():
    assert check_command("echo /tmp/x" + " y" * 300 + " {a,b}").verdict == "allow"


def test_launcher_command_string_past_the_depth_limit_is_refused():
    # runuser -c reads its string like sh -c; here it sits three shells deep.
    _refused("""sh -c 'sh -c "sh -c \\"runuser -u u -c ls\\""'""")


def test_launcher_command_string_within_the_depth_limit_stays_allowed():
    assert check_command("runuser -u u -c ls").verdict == "allow"


def test_folder_name_past_the_length_limit_is_refused_for_cd_and_find_execdir():
    deep = "/" + "abc/" * 1100
    _refused("cd " + deep + " && ls")
    _refused("cd " + deep + " && find . -execdir ls {} ;")


def test_a_deep_cd_inside_a_pipeline_is_a_subshell_and_stays_allowed():
    assert check_command("cd " + "/" + "abc/" * 1100 + " | ls").verdict == "allow"


def test_printed_text_past_the_size_limit_is_refused():
    # printf repeats its format until the arguments are used up: 70,000 arguments print more than 200 KB.
    _refused("printf '%s%s%s%s' " + "abc " * 70000 + "| sh")


def test_short_printed_text_stays_allowed():
    assert check_command("printf '%s' xxx | sh").verdict == "allow"


def test_more_than_200_substitutions_in_one_quoted_string_are_refused():
    _refused('echo "' + "$(ls) " * 210 + '"')
    assert check_command('echo "' + "$(ls) " * 20 + '"').verdict == "allow"


def test_pipeline_with_more_than_64_readings_is_refused():
    pipeline = " | ".join(["ls $A $B"] * 4)
    _refused('A=a; [ -n "$Q" ] && A=b; B=a; [ -n "$Q" ] && B=b; ' + pipeline)


@pytest.mark.parametrize("value", ["!!!!", "ab", "AAA", "", "A" * 3])
def test_encoded_command_that_is_not_base64_is_not_decoded(value):
    assert _decode_encoded_command(value) is None


def test_encoded_command_with_an_impossible_base64_length_is_not_decoded():
    # five data characters cannot be base64: the decoder raises a ValueError and nothing is read
    assert _decode_encoded_command("AAAAA") is None


def test_encoded_command_that_is_not_a_program_is_allowed():
    assert check_command("pwsh -EncodedCommand !!!!").verdict == "allow"
    assert check_command("pwsh -EncodedCommand AAAAA").verdict == "allow"


def test_encoded_command_over_the_length_limit_is_refused():
    _refused("pwsh -EncodedCommand " + "A" * 100001)


class _Spoofed(str):
    """A str subclass that lies about its class and its text: only its stored characters may be read."""

    @property
    def __class__(self):  # type: ignore[override]
        return int

    def __str__(self):
        return "echo hi"


def test_str_subclass_is_read_from_its_stored_text_not_from_its_own_methods():
    r = check_command(_Spoofed("rm -rf /usr"))
    assert r.verdict == "block"
    assert r.rule == "destructive:rm_root_home"
    assert check_command(_Spoofed("echo hi")).verdict == "allow"
