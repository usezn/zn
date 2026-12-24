"""An OSC sequence (with its body) is deleted from the view without escape sequences. A value that only the view
without invisible characters can join (split by a zero-width character, or wrapped over two lines) must still be
masked when it sits inside an OSC body, or after an OSC opener with no terminator. Same rows as
packages/zn-gate/test/redact_ansi_osc_body.test.js. Invented values."""

import unittest

from zn_gate.rules import redact_secrets

ZW = "\u200b"
GHP = "ghp_" + "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW2xY4zA6"
AWS = "AKIA" + "Q7W3E9R2T5Y8U4P6"


def zw(v):
    return v[:12] + ZW + v[12:]


def wrapped(v):
    return v[:10] + "\n" + v[10:]


GHP_PIECES = [GHP[:12], GHP[12:]]
AWS_PIECES = [AWS[:10], AWS[10:]]
ROWS = [
    ("osc_cut_off_then_zw_key", "\x1b]0;title\nkey: " + zw(GHP) + " end", GHP_PIECES),
    ("c1_osc_cut_off_then_zw_key", "a \u009d b\nkey: " + zw(GHP) + " end", GHP_PIECES),
    ("osc_cut_off_then_wrapped_key", "\x1b]0;title\nkey: " + wrapped(AWS), AWS_PIECES),
    ("misdecoded_quote_then_wrapped_key", "\u00e2\u20ac\u009d\nkey: " + wrapped(AWS), AWS_PIECES),
    ("json_osc_cut_off_then_zw_key", "\\u001b]0;title key " + zw(GHP) + " end", GHP_PIECES),
    ("zw_key_in_osc_title", "\x1b]0;" + zw(GHP) + "\x07 end", GHP_PIECES),
    ("zw_key_in_osc8_link", "\x1b]8;;https://example.com/?t=" + zw(GHP) + "\x1b\\link\x1b]8;;\x1b\\ end", GHP_PIECES),
    ("zw_key_in_c1_osc", "\u009d0; key " + zw(GHP) + " \u009c end", GHP_PIECES),
]


def shown(out, pieces):
    for p in pieces:
        for i in range(0, len(p) - 7, 2):
            if p[i:i + 8] in out:
                return p[i:i + 8]
    return None


class OscBody(unittest.TestCase):
    def test_a_value_hidden_by_an_osc_body_is_masked(self):
        for name, text, pieces in ROWS:
            out = redact_secrets(text)[0]
            self.assertIsNone(shown(out, pieces), "%s: %r" % (name, out))

    def test_an_osc_opener_with_no_terminator_does_not_hide_a_split_key(self):
        text = "k " + AWS[:8] + "\u009d" + AWS[8:] + " end"
        out = redact_secrets(text)[0]
        self.assertIsNone(shown(out, [AWS[:8], AWS[8:]]), repr(out))

    def test_text_with_osc_sequences_and_no_secret_is_unchanged(self):
        t = "\x1b]0;build title\x07ok\n\x1b]0;cut off title\nline two " + ZW + "x"
        self.assertEqual(redact_secrets(t)[0], t)


if __name__ == "__main__":
    unittest.main()
