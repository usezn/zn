"""Provider keys cut inside a JSON string by an escaped break: the characters backslash-n, backslash-r backslash-n,
backslash-t, or a backslash-u escape of a no-break space, a line or paragraph separator or a zero-width character,
as they arrive in a tool result.

The same cases run in Node.js (test/scrub_split_key_json_escapes.test.js). Every key is fictitious and built at run
time from a public prefix and a deterministic body.
"""

import time
import unittest

from zn_gate.rules import redact_secrets

ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
HEX = "0123456789abcdef"


def body(n, alphabet=ALNUM):
    return "".join(alphabet[(i * 7 + 3) % len(alphabet)] for i in range(n))


# (name, key, offset of the body): prefix families the break join covers.
KEYS = [
    ("aws AKIA", "AKIA" + body(16, UPPER), 4),
    ("github", "ghp_" + body(36), 4),
    ("github fine-grained", "github_pat_" + body(22) + "_" + body(59), 11),
    ("gitlab", "glpat-" + body(20), 6),
    ("stripe", "sk_" + "test_" + body(24), 8),
    ("google api", "AIza" + body(35), 4),
    ("huggingface", "hf_" + body(34), 3),
    ("npm", "npm_" + body(36), 4),
    ("twilio", "SK" + body(32, HEX), 2),
    ("groq", "gsk_" + body(52), 4),
    ("xai", "xai-" + body(80), 4),
]

# Each break is the literal text that sits inside the JSON string (a backslash and a letter, not the control character).
BREAKS = [
    ("escaped LF", "\\n"),
    ("escaped CRLF", "\\r\\n"),
    ("escaped tab", "\\t"),
    ("escaped no-break space", "\\u00a0"),
    ("escaped line separator", "\\u2028"),
    ("escaped paragraph separator", "\\u2029"),
    ("escaped zero-width space", "\\u200b"),
    ("escaped zero-width space, upper case", "\\u200B"),
    ("escaped LF inside a JSON string inside a JSON string", "\\\\n"),
]


def leftover(key, off, out):
    """The first 8 characters of the key body still readable in out, or ''."""
    secret = key[off:]
    for i in range(len(secret) - 7):
        if secret[i:i + 8] in out:
            return secret[i:i + 8]
    return ""


def redact(text):
    return redact_secrets(text)[0]


class SplitKeyJsonEscapes(unittest.TestCase):
    def test_a_key_cut_by_an_escaped_break_inside_a_json_string_is_redacted(self):
        for name, key, off in KEYS:
            for cut in (len(key) - 1, len(key) - 5, off + 3):
                for bname, brk in BREAKS:
                    with self.subTest(key=name, cut=cut, brk=bname):
                        out = redact('{"output": "ran ' + key[:cut] + brk + key[cut:] + ' ok"}')
                        self.assertEqual(leftover(key, off, out), "", out)
                        self.assertTrue(out.startswith('{"output": "ran [REDACTED'), out)
                        self.assertTrue(out.endswith(' ok"}'), out)

    def test_the_shortest_case_cut_by_each_escaped_break(self):
        for bname, brk in BREAKS:
            with self.subTest(brk=bname):
                text = '{"a": "AKIA' + "FAKE" * 3 + "FAK" + brk + 'E"}'
                self.assertEqual(redact(text), '{"a": "[REDACTED_AWS_KEY]"}')

    def test_a_key_that_ends_a_sentence_keeps_the_full_stop(self):
        text = '{"o": "Rotate AKIA' + body(15, UPPER) + '\\nZ. Then deploy."}'
        self.assertEqual(redact(text), '{"o": "Rotate [REDACTED_AWS_KEY]. Then deploy."}')

    def test_a_complete_key_does_not_take_what_follows_its_escaped_break(self):
        self.assertEqual(redact('{"o": "' + "AKIA" + body(16, UPPER) + '\\nOK"}'), '{"o": "[REDACTED_AWS_KEY]\\nOK"}')
        self.assertEqual(redact('{"o": "' + "ghp_" + body(36) + '\\nrun"}'), '{"o": "[REDACTED_GITHUB_TOKEN]\\nrun"}')

    def test_escaped_breaks_in_ordinary_json_text_are_left_alone(self):
        for text in (
            '{"o": "The sample id AKIAFAKEFAKEFAKE\\nand the rest of the paragraph."}',
            '{"o": "Ends with AKIAEXAMPLE\\nNext line of prose here."}',
            '{"o": "token ghp_' + body(20) + '\\nwas rotated yesterday."}',
            '{"o": "- ghp_\\n- item one\\n- AKIA\\n- ASIA\\n* sk-\\n* proj\\n1. hf_\\n2. done"}',
            '{"o": "AKIA' + body(15, UPPER) + '\\nE=1"}',
            '{"o": "Line one has words.\\nLine two has more words.\\nkey-value pairs follow\\nhere.\\tDone.\\u00a0Ok."}',
            '{"path": "C:\\\\new\\\\table\\\\ghp_notes\\\\nfile.txt"}',
            '{"o": "skip\\u2028the\\u200bnext\\u00a0words, sk-learn and hf_hub are libraries"}',
        ):
            with self.subTest(text=text):
                self.assertEqual(redact(text), text)

    def test_a_long_run_of_backslashes_costs_one_look_per_position(self):
        text = "AKIA" + body(10, UPPER) + "\\" * 50000 + "n" + body(10, UPPER)
        start = time.monotonic()
        redact(text)
        self.assertLess(time.monotonic() - start, 2)


if __name__ == "__main__":
    unittest.main()
