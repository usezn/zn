"""Length limits of the destructive-command check that must refuse rather than skip: a long -EncodedCommand value, and
whitespace or long path literals in the delete calls of interpreter one-liners. Fictitious paths only; nothing here is
run. Node twin: test/destructive_encoded_and_interpreter_caps.test.js (same cases)."""

import base64
import time
import unittest

from zn_gate.destructive import check_command

RM_BLOCK = ("block", "destructive:rm_root_home")
OVERFLOW = ("block", "destructive:too_many_commands")
ALLOW = ("allow", "none")


def _rule(cmd):
    r = check_command(cmd)
    return r.verdict, r.rule


def _enc(text):
    return base64.b64encode(text.encode("utf-16-le")).decode("ascii")


class EncodedCommandCapTests(unittest.TestCase):
    def test_short_encoded_delete_is_read(self):
        self.assertEqual(_rule("pwsh -enc " + _enc("Remove-Item -Recurse -Force C:\\ #")), RM_BLOCK)

    def test_value_over_the_cap_is_refused(self):
        value = _enc("Remove-Item -Recurse -Force C:\\ #" + "x" * 40000)
        self.assertGreater(len(value), 100000)
        self.assertEqual(_rule("pwsh -enc " + value), OVERFLOW)
        self.assertEqual(_rule("pwsh -NoProfile -EncodedCommand " + value), OVERFLOW)
        # Not base64 at all, but too long to read: refused too.
        self.assertEqual(_rule("pwsh -ec " + "A" * 100001 + "!"), OVERFLOW)

    def test_benign_encoded_commands_stay_allowed(self):
        self.assertEqual(_rule("pwsh -enc " + _enc("Get-ChildItem")), ALLOW)
        value = _enc("Write-Output hello #" + "x" * 30000)
        self.assertLess(len(value), 100000)
        self.assertEqual(_rule("pwsh -enc " + value), ALLOW)


class InterpreterWhitespaceTests(unittest.TestCase):
    def test_padding_before_the_path_is_read(self):
        for n in (21, 300, 5000):
            pad = " " * n
            for cmd in (
                "python3 -c \"import shutil; shutil.rmtree(" + pad + "'/etc')\"",
                "python3 -c \"import shutil; shutil.rmtree" + pad + "('/etc')\"",
                "python3 -c \"import shutil, os; shutil.rmtree(os.path.expanduser(" + pad + "'~'))\"",
                "python3 -c \"import shutil; shutil.rmtree(\n" + pad + "'/etc')\"",
                "node -e \"require('fs').rmSync(" + pad + "'/etc', {recursive:" + pad + "true})\"",
                "perl -e 'use File::Path; remove_tree(" + pad + "\"/etc\")'",
                "ruby -e 'require \"fileutils\"; FileUtils.rm_rf(" + pad + "\"/etc\")'",
                "perl -e 'unlink" + pad + "glob(" + pad + "\"/etc/*\")'",
            ):
                self.assertEqual(_rule(cmd), RM_BLOCK, (n, cmd[:40]))

    def test_padding_in_benign_code_stays_allowed(self):
        pad = " " * 500
        self.assertEqual(_rule("python3 -c \"print(" + pad + "1)\""), ALLOW)
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree(" + pad + "'build')\""), ALLOW)
        # fs.rmSync without recursive stays allowed, as before.
        self.assertEqual(_rule("node -e \"require('fs').rmSync(" + pad + "'/etc')\""), ALLOW)


class InterpreterLiteralTests(unittest.TestCase):
    def test_long_literal_is_read(self):
        path = "/etc" + "/." * 100
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree('" + path + "')\""), RM_BLOCK)
        self.assertEqual(_rule("node -e \"require('fs').rmSync('" + path + "', {recursive:true})\""), RM_BLOCK)
        self.assertEqual(_rule("ruby -e 'require \"fileutils\"; FileUtils.rm_rf(\"" + path + "\")'"), RM_BLOCK)

    def test_literal_longer_than_the_window_is_refused(self):
        path = "/etc" + "/." * 5000
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree('" + path + "')\""), OVERFLOW)
        self.assertEqual(_rule("node -e \"require('fs').rmSync('" + path + "', {recursive:true})\""), OVERFLOW)

    def test_benign_literals_stay_allowed(self):
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree('build')\""), ALLOW)
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree('build/" + "a" * 300 + "')\""), ALLOW)
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree('build', ignore_errors=True)\""), ALLOW)


class InterpreterKeywordTests(unittest.TestCase):
    def test_path_keyword_after_other_keywords_is_read(self):
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree(ignore_errors=True, path='/etc')\""), RM_BLOCK)
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree(ignore_errors=True,path=Path('/usr'))\""), RM_BLOCK)

    def test_path_keyword_outside_the_call_stays_allowed(self):
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree('build'); d = dict(a=1, path='/etc')\""), ALLOW)
        self.assertEqual(_rule("python3 -c \"import shutil; shutil.rmtree(ignore_errors=True, path='build')\""), ALLOW)


class InterpreterTimingTests(unittest.TestCase):
    def test_many_delete_calls_stay_fast(self):
        for code in (
            "shutil.rmtree(" * 12000,
            "rmSync('/', " * 12000,
            "shutil.rmtree(" + " " * 150000 + "x",
            "rmtree('" + "a" * 150000,
            "rmtree(a, path=" * 10000,
        ):
            # CPU time, not wall time: a busy shared host does not run this process for part of the wall clock.
            t0 = time.process_time()
            check_command("python3 -c \"" + code + "\"")
            self.assertLess(time.process_time() - t0, 3.0, code[:30])


if __name__ == "__main__":
    unittest.main()
