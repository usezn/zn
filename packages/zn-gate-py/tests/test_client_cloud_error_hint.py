"""
cloud_error_hint: one plain sentence per failure kind, with no traceback
and no address in it. Errors are built by hand; nothing opens a socket.
"""

import io
import urllib.error

import pytest

from zn_gate.client import cloud_error_hint

URL = "https://api.example.com/v30/analyze"


def _http(code, body=b""):
    return urllib.error.HTTPError(URL, code, "msg", {}, io.BytesIO(body))


CASES = [
    (_http(401), "did not accept the API key"),
    (_http(403), "did not accept the API key"),
    (_http(500), "HTTP 500"),
    (_http(402, b'{"code":"TRIAL_ENDED"}'), "will not help"),
    (_http(429, b'{"code":"rate_limited","retry_after":30}'), "wait a minute and try again"),
    (_http(429, b'{"code":"MONTHLY_LIMIT_REACHED"}'), "will not help"),
    (_http(429, b'{"code":"INSUFFICIENT_QUOTA"}'), "will not help"),
    (_http(429), "per-minute limit or the monthly quota"),
    (_http(429, b"not json"), "per-minute limit or the monthly quota"),
    (TimeoutError("timed out"), "took too long"),
    (urllib.error.URLError(TimeoutError("timed out")), "took too long"),
    (urllib.error.URLError("name not known"), "could not be reached"),
    (ValueError("bad value"), "The cloud check failed."),
]


@pytest.mark.parametrize("exc,expected", CASES)
def test_hint_text(exc, expected):
    assert expected in cloud_error_hint(exc)


@pytest.mark.parametrize("exc,expected", CASES)
def test_hint_is_one_plain_sentence(exc, expected):
    hint = cloud_error_hint(exc)
    assert "\n" not in hint
    assert "Traceback" not in hint
    assert "example.com" not in hint
    assert "http://" not in hint and "https://" not in hint
    assert hint.endswith((".", "later."))
    assert hint.count(". ") == 0


def test_address_in_error_message_is_not_echoed():
    exc = urllib.error.URLError(f"cannot connect to {URL}")
    assert URL not in cloud_error_hint(exc)


@pytest.mark.parametrize("code", [402, 429])
def test_quota_hints_never_say_to_try_again_later(code):
    assert "try again later" not in cloud_error_hint(_http(code, b'{"code":"MONTHLY_LIMIT_REACHED"}'))


def test_server_error_still_says_try_again_later():
    assert "try again later" in cloud_error_hint(_http(503))


def test_error_code_is_remembered_after_the_response_is_closed():
    exc = _http(429, b'{"code":"rate_limited"}')
    assert "wait a minute" in cloud_error_hint(exc)
    exc.close()
    assert "wait a minute" in cloud_error_hint(exc)


def test_odd_error_code_is_ignored():
    hint = cloud_error_hint(_http(429, b'{"code":"<script>alert(1)</script>"}'))
    assert "script" not in hint
