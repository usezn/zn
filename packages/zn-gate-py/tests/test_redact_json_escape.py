"""Text serialised as JSON (the evidence preview of a tool call's arguments): a secret that starts a line or
follows a tab is preceded by the two characters of the escape, so it must still be redacted. Fake values only.
The Node.js package reads the same fixture (test/redact_json_escape.test.js)."""
import hashlib
import json
from pathlib import Path

import pytest

from zn_gate import evidence
from zn_gate.rules import redact_secrets, sanitize_tool_result

from ._timing import assert_linear
from .test_rules_providers import ALNUM, B64, _body
from .test_rules_providers import CASES as PROVIDER_CASES

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "redact_json_escape_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_redact_secrets_masks_it(case):
    out = redact_secrets(case["input"])[0]
    assert case["secret"] not in out, out
    assert case["keep"] in out, out
    assert "[REDACTED_" in out, out


@pytest.mark.parametrize("case", CASES["negatives"], ids=lambda c: c["name"])
def test_redact_secrets_leaves_it_alone(case):
    assert redact_secrets(case["input"])[0] == case["input"]


def test_preview_of_object_payload_and_json_text_hides_a_secret_at_line_start():
    key = "AKIAIOSFODNN7EXAMPLE"
    obj = {"text": "line one\n" + key, "nested": {"list": ["x\n" + key]}}
    text = json.dumps(obj, separators=(",", ":"))
    for raw, as_str in ((obj, text), (text, text), ({"a": "b\n" + key}, json.dumps({"a": "b\n" + key}, separators=(",", ":")))):
        preview = evidence._preview_of(raw, as_str)
        assert key not in preview, preview
        assert "[REDACTED_AWS_KEY]" in preview, preview


def test_payload_hash_is_still_the_hash_of_the_unredacted_json():
    obj = {"text": "line one\nAKIAIOSFODNN7EXAMPLE"}
    rec = evidence._build_record({"agent": "t", "phase": "tool-call", "tool_name": "x", "payload": obj, "verdict": "allow"}, "0" * 64)
    want = hashlib.sha256(json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    assert rec["payload_sha256"] == want
    assert "AKIAIOSFODNN7EXAMPLE" not in rec["payload_preview"]


def test_a_colored_secret_at_the_start_of_a_line_of_json_text_is_masked():
    key = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
    for value in ("x\n\x1b[31m" + key + "\x1b[0m", "x\n" + key[:9] + "\x1b[1m" + key[9:], "x\t" + key[:9] + "\u200b" + key[9:]):
        obj = {"text": value}
        text = json.dumps(obj, ensure_ascii=False)
        for out in (redact_secrets(text)[0], evidence._preview_of(obj, text), evidence._preview_of(text, text)):
            assert key[:9] not in out and key[9:] not in out, out
            assert "[REDACTED_" in out, out


# Every kind of secret after an escaped break, in JSON text and in JSON text inside JSON text (each level doubles the
# backslashes): the provider formats and the rules that are not a provider format. An AWS secret access key has no
# format of its own (40 letters and digits): only the name next to it gives it away. (name, text, parts that must go)
PEM_LINES = [_body(64, B64[i:] + B64[:i]) for i in range(6)]
SECRET_KINDS = [(rule, text, [text[-16:]]) for rule, _node_type, text, _near_miss in PROVIDER_CASES if rule != "secret:url_password"] + [
    ("github token", "ghp_" + _body(36), [_body(36)]),
    ("github fine-grained token", "github_pat_" + _body(22) + "_" + _body(59), [_body(59)]),
    ("openai key", "sk-proj-" + _body(48), [_body(48)]),
    ("anthropic key", "sk-ant-api03-" + _body(95), [_body(95)]),
    ("jwt", "eyJhbGciOiJIUzI1NiJ9.eyJ" + _body(37) + "." + _body(43), [_body(37), _body(43)]),
    ("aws secret key with its name", "aws_secret_access_key=" + _body(40, B64), [_body(40, B64)]),
    ("assignment", "DB_PASSWORD=" + _body(24), [_body(24)]),
    ("url password", "postgres://app_rw:" + _body(24) + "@db.internal:5432/appdb", [_body(24)]),
    ("private key", "\n".join(["-----BEGIN RSA PRIVATE KEY-----"] + PEM_LINES + ["-----END RSA PRIVATE KEY-----"]), PEM_LINES),
]
BREAKS = ["\\n", "\\r\\n", "\\t", "\\u000a", "\\u000D\\u000A"]


def _inner(text):
    return json.dumps(text)[1:-1]


def _json_texts(value):
    """The value between two breaks, in one to three levels of JSON text: (break, levels, [head, value as written, tail])."""
    for esc in BREAKS:
        parts = ['{"log":"first line' + esc, _inner(value), esc + 'last line","n":1}']
        for depth in (1, 2, 3):
            yield esc, depth, parts
            parts = ['{"body":"' + _inner(parts[0]), _inner(parts[1]), _inner(parts[2]) + '"}']


@pytest.mark.parametrize("name,value,gone", SECRET_KINDS, ids=lambda v: v if isinstance(v, str) and len(v) < 40 else "")
def test_every_kind_after_an_escaped_break_is_masked_and_the_text_around_it_is_kept(name, value, gone):
    for esc, depth, parts in _json_texts(value):
        text = "".join(parts)
        where = "%s after %s, %d level(s)" % (name, esc, depth)
        out = redact_secrets(text)[0]
        clean = sanitize_tool_result({"content": [{"type": "text", "text": text}]})[0]["content"][0]["text"]
        by_name = sanitize_tool_result("tool", text)["sanitized_content"]
        for got in (out, clean, by_name):
            for piece in gone:
                assert piece not in got, where + ": " + got
            assert got.startswith(parts[0]) and got.endswith(parts[2]), where + " changed the text around it: " + got
            data = json.loads(got)
            for _ in range(depth - 1):
                data = json.loads(data["body"])
            first, last = json.loads('"first line' + esc + '"'), json.loads('"' + esc + 'last line"')
            assert data["log"].startswith(first) and data["log"].endswith(last) and data["n"] == 1, where + ": " + got


@pytest.mark.parametrize("plain", [
    "C:\\new\\notes.txt",
    "open C:\\temp\\build\\readme.md, then C:\\users\\test\\file.bin",
    "first line\nsecond line of the note\tand a tab",
    "the password:\nis asked for on the next screen",
    "caf\u00e9 1234\n\u00e9t\u00e9 5678",
    'check("API_KEY=\\n" + value);',
])
def test_a_break_in_front_of_a_word_changes_nothing(plain):
    text = plain
    for depth in range(4):
        assert redact_secrets(text)[0] == text, depth
        text = json.dumps({"body": text})


def test_the_time_to_read_the_escapes_of_json_text_grows_with_its_length():
    line = "the build wrote the report to C:\\out\\notes.txt\n"
    key = "ghp_" + _body(36)
    for label, unit in (("log lines", line), ("log lines with a key", line + key + "\n")):
        assert_linear(redact_secrets, lambda k, u=unit: json.dumps({"log": u * k}), 2000, label)
    for label, unit in (("backslashes", "\\"), ("escapes", "\\n"), ("escapes and letters", "\\nx"),
                        ("escapes with four backslashes", "\\\\\\\\n"), ("an escape after an escape", "\\u000a\\t1")):
        assert_linear(redact_secrets, lambda k, u=unit: u * k, 20000, label)


@pytest.mark.parametrize("sep", ["\n", "\t", "\r\n"])
def test_redact_secrets_masks_what_it_masks_without_the_reading_of_the_escapes(sep):
    # The rules run in order: a key found only after an escape must not take a longer value out of their reach.
    key = "ghp_" + _body(36)
    for value in ("DB_PASSWORD=I2Gm" + sep + "3Y7WkQ9" + sep + key, "DB_PASSWORD=I2Gm9xQ2" + sep + key + sep + "end"):
        out = redact_secrets(json.dumps({"log": value}))[0]
        for piece in ("I2Gm", key, _body(36)):
            assert piece not in out, out


def test_the_preview_of_a_member_whose_name_says_that_it_is_a_secret_hides_the_whole_value():
    # The value is a line that a rule of its own would mask only in part.
    token = ALNUM
    for value in ("Authorization: Bearer " + token, "api_key: " + token[:20] + " v1.2.3", "\x1b[1;32mapi_key: " + token[:20] + " "):
        for obj, want in (({"password": value}, '{"password":"[REDACTED_SECRET]"}'),
                          ({"note": "x", "password": value}, '{"note":"x","password":"[REDACTED_SECRET]"}')):
            text = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
            assert evidence._preview_of(obj, text) == want, value


def test_a_value_that_only_one_of_the_readings_finds_is_masked_in_a_text_with_terminal_and_json_escapes():
    from zn_gate.rules import redact_scan_secrets
    token, key, aws = "xKnZGDDvFIZKh", "sk_live_" + _body(24), "AKIAVAXSNIN"
    # Without its terminal escapes the first text turns into another JSON escape, the second glues a letter to the
    # key, and in the third the reading of the terminal escapes turns the quoted value down.
    for text, gone in (('{"text":"mail\\tapi_key: ' + token + '\\\\u001bnuyLRwc"}', (token, "nuyLRwc")),
                       ('{"text":"\\u001b4242\\tx\u009b\\n' + key + ',"}', (key,))):
        for out in (redact_secrets(text)[0], redact_scan_secrets(text)[0]):
            for piece in gone:
                assert piece not in out, out
            json.loads(out)
    quoted = '"password": "' + aws + '\\u001b[QJHHGWPUG\\"pf8do6 and SL5NSW7BEW|"'
    assert aws not in redact_scan_secrets(quoted)[0]
