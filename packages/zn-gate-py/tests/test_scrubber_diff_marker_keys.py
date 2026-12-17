"""A key right after a diff marker ('+' added line, '-' removed line) is redacted like the same key without it.

The same cases run in Node.js (test/scrub_diff_marker_keys.test.js). Every key is fictitious and built at run time
from a public prefix and a deterministic body.
"""

import unittest

from zn_gate.rules import redact_secrets

ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
HEX = "0123456789abcdef"
DIGITS = "0123456789"


def body(n, alphabet=ALNUM, step=7):
    return "".join(alphabet[(i * step + 3) % len(alphabet)] for i in range(n))


KEYS = [
    ("azure storage", "AccountKey=" + body(86, ALNUM + "+/") + "=="),
    ("postman", "PMAK-" + body(24, HEX) + "-" + body(34, HEX)),
    ("sendgrid", "SG." + body(22) + "." + body(43)),
    ("dynatrace", "dt0c01." + body(24) + "." + body(64)),
    ("grafana", "glsa_" + body(32) + "_" + body(8, HEX)),
    ("notion", "ntn_" + body(11, DIGITS) + body(35)),
    ("brevo", "xkeysib-" + body(64, HEX) + "-" + body(16)),
]


def probe(key):
    mid = len(key) >> 1
    return key[mid:mid + 20]


class DiffMarkerKeys(unittest.TestCase):
    def test_bare_key_after_marker(self):
        for name, key in KEYS:
            for marker in ("+", "-"):
                with self.subTest(provider=name, marker=marker):
                    out, _ = redact_secrets(marker + key)
                    self.assertNotIn(probe(key), out)
                    text = "@@ -1,2 +1,2 @@\n context\n" + marker + key + "\n context\n"
                    out, _ = redact_secrets(text)
                    self.assertNotIn(probe(key), out)

    def test_assignment_after_marker(self):
        for name, key in KEYS:
            for marker in ("+", "-"):
                for prefix in ("TOKEN=", "export TOKEN=", "  TOKEN="):
                    with self.subTest(provider=name, marker=marker, prefix=prefix):
                        out, _ = redact_secrets("--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n" + marker + prefix + key + "\n")
                        self.assertNotIn(probe(key), out)

    def test_placeholders_stay_readable(self):
        lines = [
            "-TOKEN=$" + "SOME_TOKEN_VARIABLE",
            "+TOKEN=changeme-changeme-changeme",
            "+token: ${TOKEN_FROM_ENV}",
            "-PMAK-" + "0" * 24 + "-" + "0" * 34,
            "+ntn_" + "0" * 46,
            "-- an option list item",
            "--ntn_ is a prefix",
        ]
        for line in lines:
            with self.subTest(line=line):
                out, _ = redact_secrets(line)
                self.assertEqual(out, line)


if __name__ == "__main__":
    unittest.main()
