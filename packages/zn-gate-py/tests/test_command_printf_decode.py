"""printf and echo -e text that a shell runs, Python side: the same cases as test/command_printf_decode.test.js.

The text printed is read as the command it spells. Strings are only analysed, never run. Fictitious paths only."""

import unittest

from zn_gate.destructive import check_command

REFUSED = [
    "printf '\\x72\\x6d -rf /etc' | sh",
    "printf '\\162\\155 -rf /etc' | bash",
    "printf '%b' '\\162\\155 -rf /etc' | bash",
    "echo -e '\\x72\\x6d -rf /etc' | sh",
    "echo -en '\\0162\\0155 -rf /etc' | zsh",
    "printf '\\u0072m -rf /etc' | dash",
    "printf '\\x72\\x6d\\x20-rf\\x20/etc\\n' | sh",
    "printf '\\x72\\x6d -rf /etc' | sudo sh",
    "printf '\\x72\\x6d -rf /etc' | env bash",
    "printf '\\x72\\x6d -rf /etc' | cat | sh",
    "sh -c \"$(printf '\\x72\\x6d -rf /etc')\"",
    "eval \"$(printf '\\162\\155 -rf /etc')\"",
    "eval `printf '\\x72\\x6d -rf /etc'`",
    "bash -c \"`echo -e '\\x72\\x6d -rf /etc'`\"",
    "$(printf '\\x72\\x6d') -rf /etc",
    "`printf '\\x72\\x6d'` -rf /etc",
    "printf '\\x72\\x6d -rf /etc' | xargs sh -c",
    "bash -c \"printf '\\x72\\x6d -rf /etc' | sh\"",
]
ALLOWED = [
    "printf '\\x68\\x65\\x6c\\x6c\\x6f' | sh",
    "printf '\\154\\163 docs' | bash",
    "echo -e 'ls\\x20docs' | sh",
    "sh -c \"$(echo -e 'ls\\x20docs')\"",
    "printf '%s\\n' 'ls docs' | sh",
    "printf '\\x72eboot\\n' > /tmp/zn-test/notes.txt",
    "printf '\\x72eboot' | cat",
    "echo -e '\\x72\\x6d' > /tmp/zn-test/notes.txt",
    "printf '\\x72\\x6d -rf /etc\\n' > /tmp/zn-test/notes.txt",
    "printf '\\x72\\x6d -rf /etc' | cat",
    "echo -e '\\x72\\x6d -rf /etc' | tee /tmp/zn-test/notes.txt",
]


class CommandPrintfDecode(unittest.TestCase):
    def test_literal_output_that_a_shell_runs_is_read(self):
        for c in REFUSED:
            self.assertEqual(check_command(c).rule, "destructive:rm_root_home", c)

    def test_harmless_text_and_output_nobody_runs_stay_allowed(self):
        for c in ALLOWED:
            self.assertTrue(check_command(c).allowed, c)

    def test_variables_unusual_formats_and_plain_echo_are_judged_as_written(self):
        for c in [
            "printf '\\x72\\x6d -rf %s' \"$D\" | sh",
            "printf '%5d' 3 | sh",
            "echo '\\x72\\x6d -rf /etc' | sh",
            "printf -v x '\\x72\\x6d -rf /etc'",
        ]:
            self.assertTrue(check_command(c).allowed, c)
