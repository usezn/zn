"""Decisions of two client helpers: _is_loopback_host (which hosts may use plain http) and usable_api_key (which values
are accepted as a key). The loopback table pins the current decision for each spelling, including the ones that are
refused. Fictitious values only."""

import pytest

from zn_gate import client

FAKE_KEY = "zn_test_" + "a1B2c3D4e5F6g7H8"


@pytest.mark.parametrize(
    "host, expected",
    [
        ("", False),
        (None, False),
        ("localhost", True),
        ("LOCALHOST", True),
        ("127.0.0.1", True),
        ("::1", True),
        # urlparse strips the brackets, so the bracketed form only reaches the helper when a caller passes it raw.
        ("[::1]", False),
        # ipaddress does not read the short 127.1 form as an address: refused, which is the safe side.
        ("127.1", False),
        # A trailing dot is not the name localhost as the helper compares it: refused.
        ("localhost.", False),
        ("example.com", False),
        ("0.0.0.0", False),
    ],
)
def test_loopback_host_decision(host, expected):
    assert client._is_loopback_host(host) is expected


@pytest.mark.parametrize(
    "value",
    [None, 0, 12345, b"zn_test_a1B2c3D4e5F6g7H8", [FAKE_KEY], {"key": FAKE_KEY}, ("x",), 1.5],
)
def test_non_string_key_is_not_usable(value):
    assert client.usable_api_key(value) is None


@pytest.mark.parametrize("value", ["", " ", "   ", "\t", "\n", "\r\n", " \t\n\r\f\v "])
def test_empty_or_whitespace_key_is_not_usable(value):
    assert client.usable_api_key(value) is None
