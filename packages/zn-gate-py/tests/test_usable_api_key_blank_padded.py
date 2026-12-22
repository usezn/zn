"""
usable_api_key with padded or blank input: spaces around a key of the right shape
are removed, and an empty value or one made only of whitespace is not a usable key.
All key values are fake. No network is used.
"""

import os
from unittest import mock

import pytest

from zn_gate import client

FAKE_KEY = "zn_test_fake_key_0000000000"


@pytest.mark.parametrize(
    "value",
    [
        "  " + FAKE_KEY,
        FAKE_KEY + "  ",
        "  " + FAKE_KEY + "  ",
        "\t" + FAKE_KEY + "\n",
        "\r\n " + FAKE_KEY + " \t\r\n",
    ],
)
def test_padded_key_is_returned_without_the_padding(value):
    assert client.usable_api_key(value) == FAKE_KEY


def test_unpadded_key_is_returned_unchanged():
    assert client.usable_api_key(FAKE_KEY) == FAKE_KEY


def test_empty_value_is_not_usable():
    assert client.usable_api_key("") is None


@pytest.mark.parametrize("value", [" ", "   ", "\t", "\n", "\r\n", " \t\n\r\f\v ", "  "])
def test_whitespace_only_value_is_not_usable(value):
    assert client.usable_api_key(value) is None


def test_padding_does_not_rescue_a_key_that_is_too_short():
    # 15 characters plus padding: the padding must not count toward the length.
    assert client.usable_api_key("  " + "k" * 15 + "  ") is None


def test_padded_key_from_the_environment_is_sent_without_the_padding():
    resp = mock.MagicMock()
    resp.__enter__.return_value.read.return_value = b'{"verdict": "allow"}'
    opener = mock.Mock(return_value=resp)
    env = {"ZN_API_KEY": "  " + FAKE_KEY + "\n", "ZN_CLOUD": "1"}
    with mock.patch.dict(os.environ, env), mock.patch.object(client, "_open", opener):
        os.environ.pop("ZN_LOCAL_ONLY", None)
        client.analyze("hello there", endpoint="https://api.example.com/v30/analyze")
    opener.assert_called_once()
    request = opener.call_args.args[0]
    assert request.get_header("Authorization") == "Bearer " + FAKE_KEY


@pytest.mark.parametrize("value", ["", "   ", "\t\n"])
def test_blank_key_from_the_environment_never_reaches_the_network(value):
    opener = mock.Mock()
    with mock.patch.dict(os.environ, {"ZN_API_KEY": value, "ZN_CLOUD": "1"}), \
            mock.patch.object(client, "_open", opener):
        os.environ.pop("ZN_LOCAL_ONLY", None)
        res = client.analyze("hello there", endpoint="https://api.example.com/v30/analyze")
    opener.assert_not_called()
    assert res["verdict"] == "allow"
