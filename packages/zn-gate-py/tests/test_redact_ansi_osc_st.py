"""A token with an OSC sequence ended by ST (ESC backslash) or a CSI private-mode sequence inserted inside it or
right before it, raw or JSON-escaped, is masked (redact_secrets and the evidence preview). Invented values."""

import json
import os
import random
import shutil
import tempfile
import unittest

from zn_gate.evidence import log_evidence
from zn_gate.rules import redact_secrets

_R = random.Random(77)
A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"


def fake(n):
    return "".join(_R.choice(A) for _ in range(n))


TOKENS = [("ghp", "ghp_" + fake(36)), ("npm", "npm_" + fake(36)), ("aws", "AKIA" + fake(16).upper()), ("sk", "sk_live_" + fake(24))]
SEQS = ["\x1b]0;title\x1b\\", "\x1b[?25l", "\x1b[?1049h"]


def esc(s):
    return json.dumps(s)[1:-1]


def survives(out, t):
    for i in range(0, len(t) - 7, 3):
        if t[i:i + 8] in out:
            return t[i:i + 8]
    return None


class OscSt(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _preview(self, payload):
        return log_evidence({"payload": payload, "verdict": "block", "phase": "post", "tool_name": "x"},
                            os.path.join(self.dir, "e.jsonl"))["payload_preview"]

    def _forms(self, t, seq):
        m = len(t) // 2
        return ["k " + seq + t + " e", "k " + t[:m] + seq + t[m:] + " e",
                "k " + esc(seq) + t + " e", "k " + t[:m] + esc(seq) + t[m:] + " e"]

    def test_redact_secrets(self):
        for n, t in TOKENS:
            for seq in SEQS:
                for text in self._forms(t, seq):
                    self.assertIsNone(survives(redact_secrets(text)[0], t), (n, seq, text))

    def test_evidence_preview_string_and_object(self):
        for n, t in TOKENS:
            for seq in SEQS:
                for text in self._forms(t, seq):
                    self.assertIsNone(survives(self._preview(text), t), (n, seq, text))
                m = len(t) // 2
                for text in ("k " + seq + t + " e", "k " + t[:m] + seq + t[m:] + " e"):
                    self.assertIsNone(survives(self._preview({"output": text}), t), (n, seq, text))


if __name__ == "__main__":
    unittest.main()
