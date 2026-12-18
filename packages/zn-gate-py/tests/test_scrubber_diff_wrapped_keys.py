"""A key wrapped over two added ('+') or two removed ('-') diff lines is redacted like the same key wrapped over
plain lines: the marker of the second line is read as part of the line break. Same cases as
packages/zn-gate/test/scrub_diff_wrapped_keys.test.js. Every key is fictitious and built at run time from a public
prefix and a deterministic body."""
import re

import pytest

from zn_gate.rules import redact_secrets

ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
HEX = '0123456789abcdef'


def body(n: int, alphabet: str = ALNUM, step: int = 7) -> str:
    return ''.join(alphabet[(i * step + 3) % len(alphabet)] for i in range(n))


KEYS = [
    ('aws', 'AKIA' + body(16, UPPER), 4),
    ('google', 'AIza' + body(35), 4),
    ('npm', 'npm_' + body(36), 4),
    ('shopify', 'shpat_' + body(32, HEX), 6),
    ('groq', 'gsk_' + body(52), 4),
    ('xai', 'xai-' + body(80), 4),
    ('sendgrid', 'SG.' + body(22) + '.' + body(43), 3),
    ('github', 'ghp_' + body(36), 4),
    ('gitlab', 'glpat-' + body(20), 6),
]


def shapes(a: str, b: str):
    return [
        '--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n+TOKEN=' + a + '\n+' + b + '\n',
        '@@ -1,2 +0,0 @@\n-TOKEN=' + a + '\n-' + b + '\n',
        '@@ -1 +1,2 @@\n+  token = ' + a + '\n+  ' + b + '\n',
        '@@ -1 +1,2 @@\r\n+TOKEN=' + a + '\r\n+' + b + '\r\n',
        "@@ -1 +1,2 @@\n+x = '" + a + "\n+" + b + "'\n",
    ]


def leftover(key: str, prefix: int, out: str):
    flat = re.sub(r"[\s\"'+-]", '', out)
    secret = key[prefix:].replace('-', '')
    for i in range(len(secret) - 7):
        if secret[i:i + 8] in flat:
            return secret[i:i + 8]
    return None


@pytest.mark.parametrize('name,key,prefix', KEYS, ids=[k[0] for k in KEYS])
def test_key_wrapped_over_diff_lines(name, key, prefix):
    for at in (prefix + 3, len(key) // 2, len(key) - 4):
        for text in shapes(key[:at], key[at:]):
            out = redact_secrets(text)[0]
            assert leftover(key, prefix, out) is None, (at, text, out)


@pytest.mark.parametrize('text', [
    '@@ -1 +1 @@\n-release_candidate_build_one\n+release_candidate_build_two\n',
    '--- a/configuration_file_name\n+++ b/configuration_file_name\n',
    '@@ -0,0 +1,2 @@\n+DATABASE_HOST=db.internal.example.com\n+DATABASE_PORT=5432\n',
    '- install the dependencies\n- run the test suite again\n',
    '@@ -1,2 +1,2 @@\n+AKIA is the prefix of an access key id\n+and the documentation explains it\n',
])
def test_diff_lines_that_are_not_one_token_stay_readable(text):
    assert redact_secrets(text)[0] == text
