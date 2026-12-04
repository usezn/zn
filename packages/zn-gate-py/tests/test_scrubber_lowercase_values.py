"""Lower-case secrets with an unknown prefix, assigned to a secret-named key.

A value such as a prefix plus lower-case hex, or plus lower-case letters and
digits, has the shape of a snake_case name. It is a secret when one of its
parts is long and random, and a name when every part reads as a word. The
values are random and fictitious, built at run time from a fixed seed; the
Node.js tests (test/scrub_lowercase_values.test.js) use the same shapes.
"""

import random

import pytest

from zn_gate import rules as R

SEED = 20261204
HEX = '0123456789abcdef'
LOWER_ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789'
SHAPES = [
    ('shpca_', HEX, 32),
    ('dor_v1_', HEX, 64),
    ('zn_', HEX, 48),
    ('tok_', LOWER_ALNUM, 40),
]
NAMES = [
    'my_long_variable_name',
    'get_user_by_id',
    'test_parse_config_file',
    'load_settings_from_environment',
    'sha256withrsaencryption_name',
    'deadbeef_handler',
    'build_cache_v2_for_python311',
    'redact_secrets_in_tool_results',
]


def _values():
    rng = random.Random(SEED)
    for prefix, alphabet, n in SHAPES:
        for _ in range(200):
            yield prefix + ''.join(rng.choice(alphabet) for _ in range(n))


def _redacted(text):
    return R.redact_secrets(text)[0]


def test_random_lower_case_values_are_secrets():
    missed = [v for v in _values() if R._credential_value_kind(v) != R._GENERATED_SECRET]
    # A random draw can read as words now and then (for example a 40-character
    # body with digits in fewer than three places); allow one in 200 per shape.
    assert len(missed) <= len(SHAPES), missed


def test_random_lower_case_values_are_redacted_after_a_secret_name():
    leaked = []
    for v in _values():
        out = _redacted('MY_SERVICE_TOKEN=' + v)
        if v in out or '[REDACTED_' not in out:
            leaked.append(v)
    assert len(leaked) <= len(SHAPES), leaked


@pytest.mark.parametrize('name', NAMES)
def test_snake_case_names_stay(name):
    assert R._is_non_secret_value(name)
    text = 'MY_SERVICE_TOKEN=' + name
    assert _redacted(text) == text


@pytest.mark.parametrize('part,random_part', [
    ('3f9a0c7be21d4856', True),
    ('aaaaaaaa11111111', False),
    ('1234567890123456', False),
    ('k3x9q2m7v8w1z4p6r5t0', True),
    ('sha256withrsaencryption', False),
    ('environment', False),
])
def test_random_lower_part(part, random_part):
    assert R._random_lower_part(part) is random_part
