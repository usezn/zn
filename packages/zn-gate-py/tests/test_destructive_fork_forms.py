"""The fork_bomb rule beyond the classic one-function form: the function keyword, functions that call each other, endless loops that
start background jobs, and loops that fork in perl, python, ruby and node. Mirrors packages/zn-gate/test/destructive_fork_forms.test.js;
the wide list is in the shared corpus. Only text is checked: nothing is run."""

from zn_gate.destructive import check_command
from ._timing import assert_linear


def rule(cmd):
    r = check_command(cmd)
    return str(r.rule).replace("destructive:", "") if r.verdict == "block" else "allow"


BOMBS = [
    "function f { f | f & }; f", "a(){ b|b& };b(){ a|a& };a", "f(){ f& f& };f", "f(){ f|f; };f", ":(){ :|:\\\n& };:", "f(){${IFS}f|f&${IFS}};f",
    "while true; do bash & done", "while :; do $0 & done", "until false; do sh & done", "for ((;;)); do bash & done",
    "perl -e 'fork while 1'", 'python3 -c "import os\nwhile 1: os.fork()"', "ruby -e 'loop { fork }'",
]
FINE = [
    "f(){ echo hi; }; f", "f(){ ls | wc -l; }; f", "while true; do ./server & sleep 5; done", 'while read l; do process "$l" & done < list.txt',
    "f(){ if [ $1 -gt 0 ]; then f $(($1-1)) | cat; fi; }; f 3", "perl -e 'print 1'", "f(){ f|f& }",
]


def test_fork_bomb_spellings_and_look_alikes():
    for c in BOMBS:
        assert rule(c) == "fork_bomb", repr(c)
    for c in FINE:
        assert rule(c) == "allow", repr(c)


def test_the_fork_bomb_readings_stay_linear_on_200_kb_inputs():
    for u in ("f(){ ls | wc; }; f; ", "while true; do echo a; sleep 1; done; "):
        assert_linear(rule, lambda n, u=u: u * (n // len(u)), 200 * 1024 - 8, repr(u))
    assert_linear(rule, lambda n: "".join(f"f{i}(){{ g{i}|g{i}; }};" for i in range(n)) + "f1", 6000, "many function definitions")
    assert_linear(rule, lambda n: "f(){ " + "x " * n + "}; f", 90000, "one long function body")
