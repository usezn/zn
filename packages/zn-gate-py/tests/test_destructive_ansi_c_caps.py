"""A limit hit while the text inside $'...' is read again must refuse the line, whatever command is in the quotes, and
every rule must apply to the decoded text. Cases: packages/zn-gate/test/fixtures/ansi_c_cap_cases.json (shared with the
Node twin, test/destructive_ansi_c_caps.test.js). Fictitious values only; nothing here is run."""

import json
from pathlib import Path

import pytest

from zn_gate.destructive import check_command

FIXTURE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "ansi_c_cap_cases.json"
pytestmark = pytest.mark.skipif(not FIXTURE.exists(), reason="needs the monorepo fixtures")
FX = json.loads(FIXTURE.read_text(encoding="utf-8")) if FIXTURE.exists() else {"pads": {}, "bodies": []}


def _prefix(pad):
    p = FX["pads"][pad]
    return "L=" + "a" * p["assign"] + "; " + "echo $L; " * p["uses"] if p["assign"] else ""


def _command(pad, body):
    # The first letter of the body is written as a hex escape, so only the ANSI-C reading can see the command.
    return "bash -c $'" + _prefix(pad) + "\\x%02x" % ord(body[0]) + body[1:] + "'"


def _plain(pad, body):
    return "bash -c '" + _prefix(pad) + body + "'"


@pytest.mark.parametrize("pad", list(FX["pads"]))
@pytest.mark.parametrize("body", FX["bodies"], ids=[b["id"] for b in FX["bodies"]])
def test_ansi_c_cap_cases(pad, body):
    over = pad.startswith("over")
    r = check_command(_command(pad, body["text"]))
    if body["rule"] and not over:
        assert (r.verdict, r.rule) == ("block", "destructive:" + body["rule"])
    elif body["rule"]:
        assert r.verdict == "block"
        assert r.rule in ("destructive:" + body["rule"], "destructive:too_many_commands"), r.rule
    elif not over:
        assert (r.verdict, r.rule) == ("allow", "none")


def test_same_over_cap_lines_in_plain_quotes_are_refused():
    for pad in ("over_many_uses", "over_long_value"):
        for body in (b for b in FX["bodies"] if b["rule"]):
            assert check_command(_plain(pad, body["text"])).verdict == "block", (pad, body["id"])


def test_locale_form_command_string_is_unwrapped():
    # The locale form $"..." is read like "..." (bash only translates the text, it does not stop it from running).
    for pad in FX["pads"]:
        over = pad.startswith("over")
        for body in FX["bodies"]:
            r = check_command('bash -c $"' + _prefix(pad) + body["text"] + '"')
            got = (r.verdict, r.rule)
            if body["rule"] and not over:
                assert got == ("block", "destructive:" + body["rule"]), (pad, body["id"])
            elif body["rule"]:
                assert got[0] == "block", (pad, body["id"])
            elif not over:
                assert got == ("allow", "none"), (pad, body["id"])
    assert check_command('sh -c $"rm -rf /"').rule == "destructive:rm_root_home"
    assert check_command('echo $"hello"').rule == "none"
