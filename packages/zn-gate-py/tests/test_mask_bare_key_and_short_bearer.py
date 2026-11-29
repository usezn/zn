"""A bare key=<value> and a Bearer token shorter than 20 characters are masked, as in the Node package. Minimum value
length: 8 characters, no spaces. key= needs a letter and a digit and no placeholder shape; a Bearer token of 8 to 19
characters needs a digit. Every value is invented."""

import unittest

from zn_gate import rules

FAKE_VALUE = "Zq7" + "Rk2" + "Lm9" + "Xv4" + "Tp6"
FAKE_SHORT = "Zq7" + "Rk2" + "Lm9"


def redact(text):
    return rules.redact_secrets(text)[0]


class TestBareKey(unittest.TestCase):
    def test_masked(self):
        for text in ["key=" + FAKE_VALUE, "curl -d key=" + FAKE_VALUE + " https://example.com/x", "x --key=" + FAKE_VALUE,
                     "token=" + FAKE_VALUE, "secret=" + FAKE_VALUE, "a=1&secret=" + FAKE_VALUE + "&user=a"]:
            out = redact(text)
            self.assertNotIn(FAKE_VALUE, out, text)
            self.assertIn("[REDACTED_SECRET]", out)
        self.assertEqual(redact("curl -d key=" + FAKE_VALUE + " h"), "curl -d key=[REDACTED_SECRET] h")

    def test_benign_stays(self):
        for text in ["key=value", "key=my_key_name", "key=12345678", "key=abcdefghij", "key=short1", "token=${TOKEN_VALUE1}",
                     "key=$API_KEY_1", "key=<your-key-1234>", "key=YOUR_KEY_HERE_123", "monkey=Zq7Rk2Lm9Xv4",
                     "a.key=Zq7Rk2Lm9Xv4", "the key=value pair", "key = Zq7Rk2Lm9Xv4", "key=https://example.com/a1b2c3d4"]:
            self.assertEqual(redact(text), text, text)


class TestShortBearer(unittest.TestCase):
    def test_masked(self):
        for text in ["Bearer " + FAKE_SHORT, "Authorization: Bearer " + FAKE_VALUE, "curl -H 'Bearer " + FAKE_SHORT + "' h"]:
            out = redact(text)
            self.assertIn("[REDACTED_BEARER_TOKEN]", out, text)
            self.assertNotIn(FAKE_SHORT, out)

    def test_prose_and_references_stay(self):
        for text in ["Bearer authentication", "Bearer credentials are sent in a header", "use a bearer token", "Bearer token",
                     "Bearer $TOKEN1234", "Bearer ${TOKEN_1234}", "Bearer __ZN_GITHUB_TOKEN__", "Bearer abcdefghij",
                     "Bearer short1", "Bearer YOUR_TOKEN_123", "Bearer 12345678"]:
            self.assertEqual(redact(text), text, text)


if __name__ == "__main__":
    unittest.main()
