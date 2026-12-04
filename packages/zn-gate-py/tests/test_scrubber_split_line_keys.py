"""Provider keys cut by one line break (LF or CRLF) where one piece is shorter than a wrapped line.

The same cases run in Node.js (test/scrub_split_line_keys.test.js). Every key is fictitious and built at run time
from a public prefix and a deterministic body.
"""

import base64
import re
import unittest
from pathlib import Path

from zn_gate.rules import SPLIT_KEY_PREFIXES, redact_secrets

RULES_JS = Path(__file__).resolve().parents[2] / "zn-gate" / "lib" / "rules.js"

ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
HEX = "0123456789abcdef"


def body(n, alphabet=ALNUM):
    return "".join(alphabet[(i * 7 + 3) % len(alphabet)] for i in range(n))


# (name, key, offset of the body): one per prefix family the line-break join covers.
KEYS = [
    ("aws AKIA", "AKIA" + body(16, UPPER), 4),
    ("aws ASIA", "ASIA" + body(16, UPPER), 4),
    ("github", "ghp_" + body(36), 4),
    ("github fine-grained", "github_pat_" + body(22) + "_" + body(59), 11),
    ("gitlab", "glpat-" + body(20), 6),
    ("stripe", "sk_" + "test_" + body(24), 8),
    ("google api", "AIza" + body(35), 4),
    ("google oauth", "GOCSPX-" + body(28), 7),
    ("huggingface", "hf_" + body(34), 3),
    ("npm", "npm_" + body(36), 4),
    ("sendgrid", "SG." + body(22) + "." + body(43), 3),
    ("twilio", "SK" + body(32, HEX), 2),
    ("mailgun", "key-" + body(32, HEX), 4),
    ("shopify", "shpat_" + body(32, HEX), 6),
    ("digitalocean", "dop_v1_" + body(64, HEX), 7),
    ("linear", "lin_api_" + body(40), 8),
    ("databricks", "dapi" + body(32, HEX), 4),
    ("newrelic", "NRAK-" + body(27, UPPER), 5),
    ("groq", "gsk_" + body(52), 4),
    ("xai", "xai-" + body(80), 4),
    ("replicate", "r8_" + body(37), 3),
    ("square", "EAAA" + body(60), 4),
    ("zn", "zn_" + body(48, HEX), 3),
    ("openai hex", "sk-" + body(32, HEX), 3),
]


def leftover(key, off, out):
    """The first 8 characters of the key body still readable in out, or ''."""
    secret = key[off:]
    for i in range(len(secret) - 7):
        if secret[i:i + 8] in out:
            return secret[i:i + 8]
    return ""


class SplitLineKeys(unittest.TestCase):
    def test_shortest_case(self):
        text = "AKIA" + "FAKE" * 3 + "FAK" + "\n" + "E"
        self.assertEqual(redact_secrets(text)[0], "[REDACTED_AWS_KEY]")

    def test_crlf(self):
        text = "AKIA" + "FAKE" * 3 + "FAK" + "\r\n" + "E"
        self.assertEqual(redact_secrets(text)[0], "[REDACTED_AWS_KEY]")

    def test_a_key_that_ends_a_sentence_keeps_the_full_stop(self):
        text = "Rotate AKIA" + body(15, UPPER) + "\nZ. Then deploy."
        self.assertEqual(redact_secrets(text)[0], "Rotate [REDACTED_AWS_KEY]. Then deploy.")

    def test_each_prefix_split_near_the_end_and_near_the_start(self):
        for name, key, off in KEYS:
            # A one-character last line, a short last line, and a short first line (the prefix plus a few characters).
            for cut in (len(key) - 1, len(key) - 5, off + 3):
                for brk in ("\n", "\r\n"):
                    with self.subTest(key=name, cut=cut, brk=repr(brk)):
                        text = "value " + key[:cut] + brk + key[cut:] + " end"
                        out = redact_secrets(text)[0]
                        self.assertEqual(leftover(key, off, out), "", out)
                        self.assertTrue(out.startswith("value [REDACTED"), out)
                        self.assertTrue(out.endswith(" end"), out)

    def test_escaped_line_break(self):
        # A literal backslash-n (or backslash-r backslash-n), as in a JSON string or a log line.
        for name, key, off in KEYS:
            for cut in (len(key) - 1, off + 3):
                for brk in ("\\n", "\\r\\n"):
                    with self.subTest(key=name, cut=cut, brk=brk):
                        text = '{"note": "value ' + key[:cut] + brk + key[cut:] + ' end"}'
                        out = redact_secrets(text)[0]
                        self.assertEqual(leftover(key, off, out), "", out)
                        self.assertTrue(out.endswith(' end"}'), out)

    def test_escaped_shortest_case(self):
        text = "AKIA" + "FAKE" * 3 + "FAK" + "\\n" + "E"
        self.assertEqual(redact_secrets(text)[0], "[REDACTED_AWS_KEY]")

    def test_escaped_prose_is_left_alone(self):
        for text in (
            '{"log": "sample id AKIAFAKEFAKEFAKE\\nand the rest"}',
            '{"log": "Ends with AKIAEXAMPLE\\nNext line\\n- ghp_\\n- item"}',
            "C:\\new\\sk-temp\\notes.txt",
        ):
            with self.subTest(text=text):
                self.assertEqual(redact_secrets(text)[0], text)

    def test_open_ended_key_in_many_escaped_pieces_is_not_cut_short(self):
        # Joining only the first two pieces of a longer key would leave the rest readable and keep the assignment
        # rule from redacting the whole value.
        key = "sk-ant-" + "api03-" + body(93, ALNUM + "-_")
        pieces = [key[i:i + 21] for i in range(0, len(key), 21)]
        text = "export SERVICE_TOKEN='" + "\\n".join(pieces) + "'\nrun-deploy --now\n"
        out = redact_secrets(text)[0]
        self.assertEqual(leftover(key, 7, out), "", out)

    def test_quote_join(self):
        # A string closed and the next one opened with the same quote: over a line break, with a +, or both.
        joins = ('"\n"', "'\n'", '"\r\n"', '"+"', "' + '", '" +\n  "', '"\n  + "')
        for name, key, off in KEYS:
            for cut in (len(key) - 1, off + 3):
                for join in joins:
                    with self.subTest(key=name, cut=cut, join=join):
                        q = join[0]
                        text = "key = " + q + key[:cut] + join + key[cut:] + q + "\n"
                        out = redact_secrets(text)[0]
                        self.assertEqual(leftover(key, off, out), "", out)
                        self.assertTrue(out.startswith("key = " + q + "[REDACTED"), out)

    def test_quote_join_shortest_case(self):
        text = "AKIA" + "FAKE" * 3 + "FAK" + '"\n"' + "E"
        self.assertEqual(redact_secrets(text)[0], "[REDACTED_AWS_KEY]")

    def test_quoted_text_that_is_not_a_split_key_is_left_alone(self):
        for text in (
            '{"id": "AKIAFAKEFAKEFAKE"\n"name": "E"}',
            '"sample AKIAFAKEFAKEFAKE"\n"and the rest"',
            'url = "ghp_" + token',
            'msg = "sk-" + "proj"',
            # Different quotes do not make one string.
            "AKIA" + "FAKE" * 3 + "FAK" + "\"\n'" + "E",
        ):
            with self.subTest(text=text):
                self.assertEqual(redact_secrets(text)[0], text)

    def test_tab_and_unicode_spaces(self):
        # One tab, no-break space, line separator or paragraph separator between the pieces.
        for name, key, off in KEYS:
            for cut in (len(key) - 1, off + 3):
                for sep in ("\t", "\u00a0", "\u2028", "\u2029"):
                    with self.subTest(key=name, cut=cut, sep=hex(ord(sep))):
                        text = "value " + key[:cut] + sep + key[cut:] + " end"
                        out = redact_secrets(text)[0]
                        self.assertEqual(leftover(key, off, out), "", out)
                        self.assertTrue(out.endswith(" end"), out)

    def test_columns_and_spaced_prose_are_left_alone(self):
        for text in (
            "id\tAKIAFAKEFAKEFAKE\tname\tE",
            "sample AKIAEXAMPLE\u00a0and\u00a0more",
            "token ghp_" + body(20) + "\u2028was rotated",
            "- AKIA\t- ASIA\u2029* sk-\u00a0proj",
        ):
            with self.subTest(text=text):
                self.assertEqual(redact_secrets(text)[0], text)

    def test_azure_account_key(self):
        key = body(86, ALNUM + "+/") + "=="
        text = "AccountKey=" + key[:80] + "\n" + key[80:]
        self.assertEqual(redact_secrets(text)[0], "AccountKey=[REDACTED_AZURE_STORAGE_KEY]")

    def test_prose_after_a_key_like_word_is_left_alone(self):
        for text in (
            "The sample id AKIAFAKEFAKEFAKE\nand the rest of the paragraph.",
            "Ends with AKIAEXAMPLE\nNext line of prose here.",
            "token ghp_" + body(20) + "\nwas rotated yesterday.",
        ):
            with self.subTest(text=text):
                self.assertEqual(redact_secrets(text)[0], text)

    def test_markdown_list_is_left_alone(self):
        text = "- ghp_\n- item one\n- AKIA\n- ASIA\n* sk-\n* proj\n1. hf_\n2. done"
        self.assertEqual(redact_secrets(text)[0], text)

    def test_a_complete_key_does_not_take_the_next_line(self):
        aws = "AKIA" + body(16, UPPER)
        self.assertEqual(redact_secrets(aws + "\nOK")[0], "[REDACTED_AWS_KEY]\nOK")
        gh = "ghp_" + body(36)
        self.assertEqual(redact_secrets(gh + "\nrun")[0], "[REDACTED_GITHUB_TOKEN]\nrun")

    def test_an_assignment_on_the_next_line_is_not_joined(self):
        text = "AKIA" + body(15, UPPER) + "\nE=1"
        self.assertEqual(redact_secrets(text)[0], text)

    @unittest.skipUnless(RULES_JS.exists(), "needs the monorepo checkout")
    def test_prefix_table_is_the_same_in_node(self):
        src = RULES_JS.read_text(encoding="utf8")
        start = src.index("const SPLIT_KEY_PREFIXES = [")
        block = src[start:src.index("];", start)]
        node = tuple((p, int(lo), int(hi)) for p, lo, hi in re.findall(r"\['([^']+)', (\d+), (\d+)\]", block))
        self.assertEqual(node, SPLIT_KEY_PREFIXES)

    def test_base64_wrapped_at_76_is_handled_as_unbroken(self):
        blob = base64.b64encode(bytes(range(256)) * 3).decode()
        wrapped = "\n".join(blob[i:i + 76] for i in range(0, len(blob), 76))
        self.assertEqual(redact_secrets(blob)[0], blob)
        self.assertEqual(redact_secrets(wrapped)[0], wrapped)


if __name__ == "__main__":
    unittest.main()
