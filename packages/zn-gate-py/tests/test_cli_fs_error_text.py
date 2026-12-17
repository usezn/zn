"""_fs_error_text in zn_gate.cli: one case per error code it names.

Each text names the path and ends with a next step ("then try again"). An
error code the function does not name falls back to "could not be written
(<reason>)". The path is a fake one under a temporary folder."""

import errno
import os
import tempfile
import unittest

from zn_gate.cli import _fs_error_text


class FsErrorTextTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self._tmp.name, "out", "export.jsonl")

    def tearDown(self):
        self._tmp.cleanup()

    def _text(self, code, reason="x"):
        return _fs_error_text(OSError(code, reason), self.path)

    def _check(self, code, expected):
        text = self._text(code)
        self.assertIn(self.path, text)
        self.assertIn(expected, text)
        self.assertTrue(text.endswith("then try again."), text)

    def test_eacces(self):
        self._check(errno.EACCES, "is not allowed to read or change")

    def test_eperm_same_as_eacces(self):
        self.assertEqual(self._text(errno.EPERM), self._text(errno.EACCES))

    def test_enoent(self):
        self._check(errno.ENOENT, "does not exist, or a folder on its path is missing")

    def test_enotdir(self):
        self._check(errno.ENOTDIR, "is a file where a folder should be")

    def test_eisdir(self):
        self._check(errno.EISDIR, "is a folder where a file should be")

    def test_enospc(self):
        self._check(errno.ENOSPC, "is full")

    def test_erofs(self):
        self._check(errno.EROFS, "is on a read-only disk")

    def test_enametoolong(self):
        self._check(errno.ENAMETOOLONG, "is too long")

    def test_eloop(self):
        self._check(errno.ELOOP, "lead in a circle")

    @unittest.skipUnless(hasattr(errno, "EDQUOT"), "EDQUOT is not defined on this platform")
    def test_edquot(self):
        self._check(errno.EDQUOT, "disk quota is used up")

    def test_other_code_falls_back_to_reason(self):
        text = self._text(errno.EBUSY, "fake busy reason")
        self.assertIn(self.path, text)
        self.assertIn("could not be written (fake busy reason)", text)
        self.assertTrue(text.endswith("then try again."), text)

    def test_no_errno_falls_back(self):
        text = _fs_error_text(OSError("fake failure"), self.path)
        self.assertIn(f"{self.path} could not be written (fake failure)", text)
        self.assertTrue(text.endswith("then try again."), text)


if __name__ == "__main__":
    unittest.main()
