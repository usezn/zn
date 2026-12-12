"""
_cloud_verdict only reads a JSON object. Any other JSON value from the gateway
(a list, a string, a number, null) raises TypeError, which callers treat as a
failed cloud call. No network is used here.
"""

import pytest

from zn_gate import client


@pytest.mark.parametrize(
    "parsed",
    [
        ["allow"],
        "allow",
        42,
        None,
    ],
    ids=["list", "string", "number", "null"],
)
def test_cloud_verdict_rejects_a_body_that_is_not_an_object(parsed):
    with pytest.raises(TypeError, match=r"^the gateway response is not a JSON object$"):
        client._cloud_verdict(parsed)


def test_cloud_verdict_accepts_an_object():
    assert client._cloud_verdict({"verdict": " Allow "})["verdict"] == "allow"
