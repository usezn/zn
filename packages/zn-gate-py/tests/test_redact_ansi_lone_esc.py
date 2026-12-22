"""A lone ESC (not starting a complete sequence), or its written forms, inside a key or right before it, an ESC
followed by an ordinary letter or digit of the key, and an incomplete CSI or OSC at the end of the text: the secret
is still masked (redact_secrets and the evidence preview). Invented random-looking values."""

import os
import random
import shutil
import tempfile
import re
import unittest

from zn_gate.evidence import log_evidence
from zn_gate.rules import redact_secrets

_R = random.Random(4242)
A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"


def fake(n):
    return "".join(_R.choice(A) for _ in range(n))


TOKENS = [("ghp", "ghp_" + fake(36)), ("npm", "npm_" + fake(36)), ("aws", "AKIA" + fake(16).upper()), ("sk", "sk_live_" + fake(24))]
# ESC raw, then the text forms (JSON \u001b, \x1b, octal \033).
ESCS = ["\x1b", "\\u001b", "\\x1b", "\\033"]


def survives(out, t):
    for i in range(0, len(t) - 7, 3):
        if t[i:i + 8] in out:
            return t[i:i + 8]
    return None


def texts(t):
    out = []
    for e in ESCS:
        out.append("k " + e + t + " e")
        for off in (1, 4, 8, 9, 12, len(t) - 1):
            out.append("k " + t[:off] + e + t[off:] + " e")
    for tail in ("\x1b[", "\x1b]0;x", "\\u001b[", "\\u001b]0;x", "\x1b[1;"):
        out.append("k " + t + " e " + tail)
    for tail in ("\x1b[", "\x1b]0;x"):
        out.append("k " + t[:9] + "\x1b" + t[9:] + tail)
    return out


class LoneEsc(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_redact_secrets(self):
        for n, t in TOKENS:
            for text in texts(t):
                self.assertIsNone(survives(redact_secrets(text)[0], t), (n, text))

    def test_evidence_preview(self):
        for n, t in TOKENS:
            for text in texts(t):
                rec = log_evidence({"payload": text, "verdict": "block", "phase": "post", "tool_name": "x"}, os.path.join(self.dir, "e.jsonl"))
                self.assertIsNone(survives(rec["payload_preview"], t), (n, text))

    def test_plain_text_is_unchanged(self):
        t = "a \x1b b \x1b[ c"
        self.assertEqual(redact_secrets(t)[0], t)


class CutByALineBreak(unittest.TestCase):
    """A key cut in two by a line break is joined by the rules; color codes around or inside the pieces must not
    stop that."""

    def test_a_key_cut_by_a_line_break_and_a_color_code_is_masked(self):
        red, off = "\x1b[31m", "\x1b[0m"
        for key in ("ghp_" + "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2xY4zA6", "AKIA" + "Z3X7K9P2M5N8B4C6"):
            for at in (6, 12, len(key) - 4):
                a, b = key[:at], key[at:]
                for text in (
                    "k " + red + a + "\n" + b + " end",
                    "k " + red + a + off + "\n" + red + b + off + " end",
                    "k " + a[:5] + red + a[5:] + "\n" + b + " end",
                    "k " + a + "\r\n" + red + b + " end",
                    'password: "' + red + a + "\n" + b + '"',
                ):
                    out = redact_secrets(text)[0]
                    shown = re.sub("\x1b\\[[0-9;]*m|[\r\n]", "", out)
                    for i in range(len(key) - 7):
                        self.assertNotIn(key[i:i + 8], shown, repr((text, out)))
                    if text.endswith(" end"):
                        self.assertTrue(out.endswith(" end"), repr(out))


if __name__ == "__main__":
    unittest.main()
