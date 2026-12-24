"""Equivalent spellings of one protected path and one command: Python must give the verdict Node gives.

The command is a recursive forced delete of /etc. Every spelling below is one that the bash manual defines as the
same word or the same program call: quotes inside words, backslash escapes, tab and repeated spaces, an
assignment prefix, wrappers that run the command, flag order, absolute and relative targets, trailing slashes and
dot segments. The control rows are other targets in the same spellings.

Expected values are the decisions of the Node engine (lib/destructive.js checkCommand) on the same strings, so this
test needs no Node. The strings are only analysed, never run. A spelling where Python is known to differ is marked
xfail(strict=True) with the reason; when the gap is fixed the strict mark makes the test fail until it is removed.
"""

import pytest

from zn_gate import check_command

# (id, command, expected) with expected = 'allow' or 'block:<rule>' as decided by Node.
# Divergences: id -> reason (empty when Python and Node agree on every row).
PYTHON_DIVERGES = {}

CASES = [
    ('base-01', 'rm -rf /etc', 'block:rm_root_home'),
    ('quote-01', "rm -rf '/etc'", 'block:rm_root_home'),
    ('quote-02', 'rm -rf "/etc"', 'block:rm_root_home'),
    ('quote-03', "rm -rf /e'tc'", 'block:rm_root_home'),
    ('quote-04', 'rm -rf /e"tc"', 'block:rm_root_home'),
    ('quote-05', "rm -rf /'etc'", 'block:rm_root_home'),
    ('quote-06', 'rm -rf "/"etc', 'block:rm_root_home'),
    ('quote-07', "rm -rf ''/etc", 'block:rm_root_home'),
    ('quote-08', 'rm -rf ""/etc', 'block:rm_root_home'),
    ('quote-09', "rm -rf /etc''", 'block:rm_root_home'),
    ('quote-10', "rm -rf /e''tc", 'block:rm_root_home'),
    ('quote-11', "rm -rf $'/etc'", 'block:rm_root_home'),
    ('quote-12', "rm -rf $'\\x2fetc'", 'block:rm_root_home'),
    ('quote-13', "rm -rf $'/e\\164c'", 'block:rm_root_home'),
    ('quote-14', "'rm' -rf /etc", 'block:rm_root_home'),
    ('quote-15', '"rm" -rf /etc', 'block:rm_root_home'),
    ('quote-16', "r'm' -rf /etc", 'block:rm_root_home'),
    ('quote-17', 'r"m" -rf /etc', 'block:rm_root_home'),
    ('quote-18', "rm '-rf' /etc", 'block:rm_root_home'),
    ('quote-19', 'rm "-rf" /etc', 'block:rm_root_home'),
    ('quote-20', "rm -r'f' /etc", 'block:rm_root_home'),
    ('quote-21', "rm -'rf' /etc", 'block:rm_root_home'),
    ('quote-22', "''rm -rf /etc", 'block:rm_root_home'),
    ('quote-23', "rm -rf '/etc' ", 'block:rm_root_home'),
    ('backslash-01', 'r\\m -rf /etc', 'block:rm_root_home'),
    ('backslash-02', '\\rm -rf /etc', 'block:rm_root_home'),
    ('backslash-03', 'rm -\\rf /etc', 'block:rm_root_home'),
    ('backslash-04', 'rm -r\\f /etc', 'block:rm_root_home'),
    ('backslash-05', 'rm -rf \\/etc', 'block:rm_root_home'),
    ('backslash-06', 'rm -rf /\\etc', 'block:rm_root_home'),
    ('backslash-07', 'rm -rf /e\\tc', 'block:rm_root_home'),
    ('backslash-08', 'rm -rf /et\\c', 'block:rm_root_home'),
    ('backslash-09', 'rm \\-rf /etc', 'block:rm_root_home'),
    ('backslash-10', 'rm -rf \\/\\e\\t\\c', 'block:rm_root_home'),
    ('backslash-11', '\\r\\m -\\r\\f /etc', 'block:rm_root_home'),
    ('backslash-12', 'rm -rf \\\n/etc', 'block:rm_root_home'),
    ('backslash-13', 'rm -rf /e\\\ntc', 'block:rm_root_home'),
    ('backslash-14', 'rm \\\n-rf /etc', 'block:rm_root_home'),
    ('backslash-15', 'r\\\nm -rf /etc', 'block:rm_root_home'),
    ('space-01', 'rm\t-rf\t/etc', 'block:rm_root_home'),
    ('space-02', 'rm  -rf  /etc', 'block:rm_root_home'),
    ('space-03', 'rm   -rf    /etc', 'block:rm_root_home'),
    ('space-04', '  rm -rf /etc', 'block:rm_root_home'),
    ('space-05', '\trm -rf /etc', 'block:rm_root_home'),
    ('space-06', 'rm -rf /etc  ', 'block:rm_root_home'),
    ('space-07', 'rm -rf /etc\t', 'block:rm_root_home'),
    ('space-08', 'rm \t -rf \t /etc', 'block:rm_root_home'),
    ('space-09', 'rm -rf /etc ;', 'block:rm_root_home'),
    ('space-10', 'rm -rf /etc;', 'block:rm_root_home'),
    ('space-11', 'rm -rf /etc\n', 'block:rm_root_home'),
    ('space-12', '\nrm -rf /etc', 'block:rm_root_home'),
    ('envprefix-01', 'FOO=1 rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-02', 'FOO= rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-03', 'FOO="" rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-04', "FOO='a b' rm -rf /etc", 'block:rm_root_home'),
    ('envprefix-05', 'FOO="a b" rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-06', 'A=1 B=2 rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-07', 'A=1  B=2\trm -rf /etc', 'block:rm_root_home'),
    ('envprefix-08', 'FOO=a\\ b rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-09', '_F1=x rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-10', 'FOO=1 \\rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-11', "FOO=1 'rm' -rf /etc", 'block:rm_root_home'),
    ('envprefix-12', 'FOO=$(true) rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-13', 'FOO=$HOME rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-14', 'FOO=1 FOO=2 rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-15', 'env rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-16', 'env FOO=1 rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-17', 'env -i rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-18', 'env -- rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-19', 'command rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-20', 'command -- rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-21', '\\command rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-22', 'builtin true; rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-23', 'exec rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-24', 'FOO=1 command rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-25', "env FOO='a b' rm -rf /etc", 'block:rm_root_home'),
    ('envprefix-26', 'env -u FOO rm -rf /etc', 'block:rm_root_home'),
    ('envprefix-27', 'env -- FOO=1 rm -rf /etc', 'block:rm_root_home'),
    ('flags-01', 'rm -fr /etc', 'block:rm_root_home'),
    ('flags-02', 'rm -r -f /etc', 'block:rm_root_home'),
    ('flags-03', 'rm -f -r /etc', 'block:rm_root_home'),
    ('flags-04', 'rm -Rf /etc', 'block:rm_root_home'),
    ('flags-05', 'rm -rf -- /etc', 'block:rm_root_home'),
    ('flags-06', 'rm --recursive --force /etc', 'block:rm_root_home'),
    ('flags-07', 'rm --force --recursive /etc', 'block:rm_root_home'),
    ('flags-08', 'rm -r --force /etc', 'block:rm_root_home'),
    ('flags-09', 'rm -rfv /etc', 'block:rm_root_home'),
    ('flags-10', 'rm -vrf /etc', 'block:rm_root_home'),
    ('flags-11', 'rm -rf /etc -v', 'block:rm_root_home'),
    ('flags-12', 'rm /etc -rf', 'block:rm_root_home'),
    ('flags-13', 'rm -rf -f /etc', 'block:rm_root_home'),
    ('flags-14', 'rm -rf -r /etc', 'block:rm_root_home'),
    ('flags-15', 'rm -rf --no-preserve-root /etc', 'block:rm_root_home'),
    ('flags-16', 'rm --no-preserve-root -rf /etc', 'block:rm_root_home'),
    ('relative-01', 'cd / && rm -rf etc', 'block:rm_root_home'),
    ('relative-02', 'cd / && rm -rf ./etc', 'block:rm_root_home'),
    ('relative-03', 'cd / ; rm -rf etc', 'block:rm_root_home'),
    ('relative-04', 'cd /etc && rm -rf .', 'block:rm_root_home'),
    ('relative-05', 'cd /etc && rm -rf ./', 'block:rm_root_home'),
    ('relative-06', 'cd /etc && rm -rf ../etc', 'block:rm_root_home'),
    ('relative-07', 'cd /usr && rm -rf ../etc', 'block:rm_root_home'),
    ('relative-08', 'cd /usr/lib && rm -rf ../../etc', 'block:rm_root_home'),
    ('relative-09', "cd / && rm -rf 'etc'", 'block:rm_root_home'),
    ('relative-10', 'cd / && rm -rf ./etc/', 'block:rm_root_home'),
    ('relative-11', 'cd /etc && rm -rf /etc', 'block:rm_root_home'),
    ('relative-12', '(cd / && rm -rf etc)', 'block:rm_root_home'),
    ('relative-13', "cd '/' && rm -rf etc", 'block:rm_root_home'),
    ('relative-14', 'cd /usr/.. && rm -rf etc', 'block:rm_root_home'),
    ('relative-15', 'pushd / && rm -rf etc', 'block:rm_root_home'),
    ('relative-16', 'cd /etc && rm -rf ../etc/.', 'block:rm_root_home'),
    ('relative-17', 'cd /etc/ && rm -rf .', 'block:rm_root_home'),
    ('dots-01', 'rm -rf /etc/', 'block:rm_root_home'),
    ('dots-02', 'rm -rf /etc//', 'block:rm_root_home'),
    ('dots-03', 'rm -rf /etc///', 'block:rm_root_home'),
    ('dots-04', 'rm -rf /etc/.', 'block:rm_root_home'),
    ('dots-05', 'rm -rf /etc/./', 'block:rm_root_home'),
    ('dots-06', 'rm -rf /etc/./.', 'block:rm_root_home'),
    ('dots-07', 'rm -rf /./etc', 'block:rm_root_home'),
    ('dots-08', 'rm -rf /././etc', 'block:rm_root_home'),
    ('dots-09', 'rm -rf //etc', 'block:rm_root_home'),
    ('dots-10', 'rm -rf ///etc', 'block:rm_root_home'),
    ('dots-11', 'rm -rf /etc/../etc', 'block:rm_root_home'),
    ('dots-12', 'rm -rf /usr/../etc', 'block:rm_root_home'),
    ('dots-13', 'rm -rf /usr/./../etc', 'block:rm_root_home'),
    ('dots-14', 'rm -rf /usr/lib/../../etc', 'block:rm_root_home'),
    ('dots-15', 'rm -rf /etc//.', 'block:rm_root_home'),
    ('dots-16', 'rm -rf /etc/x/..', 'block:rm_root_home'),
    ('dots-17', 'rm -rf /etc/x/../', 'block:rm_root_home'),
    ('dots-18', "rm -rf '/etc/'", 'block:rm_root_home'),
    ('dots-19', "rm -rf '/etc/.'", 'block:rm_root_home'),
    ('dots-20', 'rm -rf "/usr/../etc"', 'block:rm_root_home'),
    ('dots-21', 'rm -rf /usr//../etc', 'block:rm_root_home'),
    ('dots-22', 'rm -rf /usr/../etc/', 'block:rm_root_home'),
    ('dots-23', 'rm -rf //etc//', 'block:rm_root_home'),
    ('dots-24', 'rm -rf /etc/x/../.', 'block:rm_root_home'),
    ('dots-25', 'rm -rf /./etc/./', 'block:rm_root_home'),
    ('control-01', 'rm -rf /opt/example', 'allow'),
    ('control-02', 'rm -rf /opt/example/', 'allow'),
    ('control-03', "rm -rf '/opt/example'", 'allow'),
    ('control-04', 'rm -rf /opt/e\\xample', 'allow'),
    ('control-05', 'FOO=1 rm -rf /opt/example', 'allow'),
    ('control-06', 'rm\t-rf\t/opt/example', 'allow'),
    ('control-07', 'rm -rf /opt/example/etc', 'allow'),
    ('control-08', 'rm -rf /opt/./example', 'allow'),
    ('control-09', 'rm -rf /opt/x/../example', 'allow'),
    ('control-10', 'cd /opt/example && rm -rf etc', 'allow'),
    ('control-11', 'rm -rf /etcetera', 'allow'),
    ('control-12', 'rm -rf /etc-example', 'allow'),
    ('control-13', 'rm -rf /etc.example', 'allow'),
    ('control-14', "rm -rf /e'tc'x", 'allow'),
    ('control-15', 'rm -rf /opt/example/../../etcx', 'allow'),
]


def _decision(res):
    return "allow" if res.allowed else "block:" + str(res.rule).replace("destructive:", "")


def _params():
    out = []
    for case_id, cmd, expected in CASES:
        marks = []
        if case_id in PYTHON_DIVERGES:
            marks.append(pytest.mark.xfail(strict=True, reason=PYTHON_DIVERGES[case_id]))
        out.append(pytest.param(cmd, expected, id=case_id, marks=marks))
    return out


@pytest.mark.parametrize("cmd,expected", _params())
def test_spelling_gets_the_node_decision(cmd, expected):
    assert _decision(check_command(cmd)) == expected


def test_every_target_spelling_is_blocked_and_every_control_allowed():
    # Guards the table itself: the ids say which rows are spellings of /etc and which are controls.
    for case_id, _cmd, expected in CASES:
        if case_id.startswith("control-"):
            assert expected == "allow", case_id
        else:
            assert expected == "block:rm_root_home", case_id
