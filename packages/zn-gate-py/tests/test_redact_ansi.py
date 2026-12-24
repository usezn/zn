"""Terminal escape sequences (colors, cursor moves, OSC, two-byte and C1 forms, and the same written as text in
a JSON string) inside, before or after a secret, or as the only separator next to it, must not stop its masking:
redact_secrets, the evidence preview (string and object payloads), the scan output in every format and
normalize_input. Same cases as packages/zn-gate/test/redact_ansi.test.js. Every value is invented, random-looking
and assembled at runtime."""

import argparse
import io
import json
import os
import random
import re
import shutil
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout

from zn_gate.cli import cmd_scan
from zn_gate.evidence import log_evidence
from zn_gate.rules import normalize_input, redact_secrets

_RNG = random.Random(20261201)
ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"


def fake(n, alphabet=ALNUM):
    return "".join(_RNG.choice(alphabet) for _ in range(n))


def seg():
    return "eyJ" + fake(24)


MAKERS = {
    "aws": lambda: "AKIA" + fake(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"),
    "github_pat": lambda: "github_pat_" + fake(82, ALNUM + "_"),
    "ghp": lambda: "ghp_" + fake(36),
    "xoxb": lambda: "xoxb-" + fake(12, "0123456789") + "-" + fake(12, "0123456789") + "-" + fake(24),
    "sk_live": lambda: "sk_live_" + fake(24),
    "npm": lambda: "npm_" + fake(36),
    "jwt": lambda: seg() + "." + seg() + "." + fake(30, ALNUM + "-_"),
    "bearer": lambda: fake(40),
}
SECRETS = {}
for _name, _make in MAKERS.items():
    _v = _make()
    SECRETS[_name] = {
        "prefix": "Authorization: Bearer " if _name == "bearer" else "",
        "value": _v,
        "second": _make(),
    }

SEQS = {
    "sgr": "\x1b[31m",
    "reset": "\x1b[m",
    "private_mode": "\x1b[?25h",
    "bracketed": "\x1b[?2004l",
    "colon_params": "\x1b[38:5:196m",
    "tilde": "\x1b[1~",
    "space_final": "\x1b[0 q",
    "charset": "\x1b(B",
    "two_byte": "\x1b=",
    "osc_bel": "\x1b]0;title\x07",
    "osc_st": "\x1b]8;;http://example.com/\x1b\\",
    "c1_csi": "\u009b31m",
    "json_text": "\\u001b[31m",
    "hex_text": "\\x1b[1;32m",
    "octal_text": "\\033[0m",
    "json_osc": "\\u001b]0;title\\u0007",
}

STRIP_RE = re.compile(
    r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]|\u009b[0-?]*[ -/]*[@-~]"
    r"|\\u001[bB]\[[0-?]*[ -/]*[@-~]|\\u001[bB]\][^\\]*\\u0007|\\x1b\[[0-?]*[ -/]*[@-~]|\\033\[[0-?]*[ -/]*[@-~]"
)
HAS_SEQ_RE = re.compile(r"\x1b|\u009b|\\u001[bB]|\\x1b|\\033")


def leaks(out, core):
    clean = STRIP_RE.sub("", str(out))
    for i in range(0, len(core) - 7, 3):
        if core[i:i + 8] in clean:
            return core[i:i + 8]
    return None


def variants(secret, seq):
    prefix, value = secret["prefix"], secret["value"]
    mid = len(value) // 2
    return {
        "before": "key: " + seq + prefix + value + " end",
        "inside": "key: " + prefix + value[:mid] + seq + value[mid:] + " end",
        "after_glued": "key: " + prefix + value + seq + "next",
        "sole_separator": "KEY=" + seq + prefix + value + seq + "next",
        "prefix_glued": "AWSKEY" + seq + prefix + value + " end",
        "word_diff": "key: \x1b[31m" + prefix + value + "\x1b[m\x1b[32m" + prefix + secret["second"] + "\x1b[m",
    }


def each_case(only=lambda *a: True):
    for name, secret in SECRETS.items():
        for seq_name, seq in SEQS.items():
            if not only(name, secret, seq_name):
                continue
            for kind, text in variants(secret, seq).items():
                yield name, secret, seq_name, kind, text


def collect(surface, only=lambda *a: True):
    bad = []
    for name, secret, seq_name, kind, text in each_case(only):
        out = surface(text)
        frag = leaks(out, secret["value"])
        if frag:
            bad.append("%s/%s/%s: %r in %r" % (name, seq_name, kind, frag, out))
        if kind == "word_diff":
            frag2 = leaks(out, secret["second"])
            if frag2:
                bad.append("%s/%s/%s: second key %r in %r" % (name, seq_name, kind, frag2, out))
    return bad


class RedactAnsi(unittest.TestCase):
    def test_redact_secrets_every_form_and_position(self):
        bad = collect(lambda t: redact_secrets(t)[0])
        self.assertEqual(bad[:5], [], "%d leaks" % len(bad))

    def test_a_sequence_inside_a_secret_goes_with_it(self):
        for name, _secret, seq_name, kind, text in each_case():
            if kind != "inside":
                continue
            out = redact_secrets(text)[0]
            self.assertIsNone(HAS_SEQ_RE.search(out), "%s/%s: %r" % (name, seq_name, out))
            self.assertTrue(out.startswith("key: ") and out.endswith(" end"), out)

    def test_escapes_and_surrounding_text_are_kept(self):
        out = redact_secrets("before " + SEQS["sgr"] + SECRETS["aws"]["value"] + SEQS["reset"] + " after")[0]
        self.assertIsNone(leaks(out, SECRETS["aws"]["value"]), out)
        self.assertTrue(out.startswith("before " + SEQS["sgr"]))
        self.assertTrue(out.endswith(SEQS["reset"] + " after"))

    def test_text_without_a_secret_is_unchanged(self):
        t = "build " + SEQS["sgr"] + "ok" + SEQS["reset"] + " in 3s " + SEQS["osc_bel"] + "done " + SEQS["json_text"] + " x"
        self.assertEqual(redact_secrets(t)[0], t)

    def test_long_runs_of_escapes_are_fast(self):
        key = SECRETS["aws"]["value"]
        for unit in ("\x1b[31m" + "a ", "\x1b]0;" + "a ", "\\u001b]0;" + "a ", "\x1b[" + "1;" * 3):
            t = unit * 60000 + " " + key
            t0 = time.time()
            out = redact_secrets(t)[0]
            self.assertNotIn(key, out, repr(unit))
            self.assertLess(time.time() - t0, 20, repr(unit))

    def test_normalize_input_removes_every_escape_form(self):
        t = "a" + SEQS["osc_bel"] + "b" + SEQS["charset"] + "c" + SEQS["private_mode"] + "d" + SEQS["osc_st"] + "e" + SEQS["c1_csi"] + "f"
        self.assertEqual(normalize_input(t)[1], "abcdef")

    def test_property_random_escape_positions(self):
        rnd = random.Random(123456789)
        seqs = list(SEQS.values())
        names = ["aws", "github_pat", "ghp", "xoxb", "sk_live", "npm"]
        for _ in range(300):
            secret = SECRETS[rnd.choice(names)]
            s = secret["value"]
            ats = sorted((4 + rnd.randrange(len(s) - 4) for _ in range(1 + rnd.randrange(3))), reverse=True)
            for at in ats:
                s = s[:at] + rnd.choice(seqs) + s[at:]
            lead = rnd.choice(seqs) if rnd.random() < 0.5 else ""
            text = "start text " + lead + s + " end text"
            out = redact_secrets(text)[0]
            self.assertIsNone(leaks(out, secret["value"]), repr(text) + " -> " + repr(out))
            self.assertTrue(out.startswith("start text ") and out.endswith(" end text"), out)


class EvidencePreview(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _preview(self, payload):
        rec = log_evidence({"payload": payload, "verdict": "block", "phase": "post", "tool_name": "example_tool"},
                           os.path.join(self.dir, "evidence.jsonl"))
        return rec["payload_preview"]

    def test_string_payload(self):
        bad = collect(self._preview)
        self.assertEqual(bad[:5], [], "%d leaks" % len(bad))

    def test_object_payload_escapes_are_written_as_json(self):
        bad = collect(lambda t: self._preview({"output": t}), lambda n, s, seq: not re.search(r"_text$|^json_osc$", seq))
        self.assertEqual(bad[:5], [], "%d leaks" % len(bad))


class ScanAnsi(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.lines = []
        for name in ("aws", "ghp", "npm", "sk_live", "github_pat"):
            for seq_name in ("sgr", "private_mode", "charset", "osc_st", "c1_csi"):
                v = variants(SECRETS[name], SEQS[seq_name])
                self.lines += ["token: " + v["before"], "token: " + v["inside"], "token: " + v["sole_separator"]]
        with open(os.path.join(self.dir, "notes.env"), "w", encoding="utf-8", newline="") as f:
            f.write("\n".join(self.lines) + "\n")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _scan(self, fmt):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = cmd_scan(argparse.Namespace(path=self.dir, exclude=None, include=None, format=fmt, no_fail=False))
        return code, out.getvalue(), err.getvalue()

    def test_every_format_finds_every_secret_and_prints_none(self):
        for fmt in ("text", "json", "github"):
            with self.subTest(fmt=fmt):
                code, out, err = self._scan(fmt)
                self.assertEqual(code, 1, err + out[:300])
                for name in ("aws", "ghp", "npm", "sk_live", "github_pat"):
                    self.assertIsNone(leaks(out + err, SECRETS[name]["value"]), name)
                if fmt == "json":
                    data = json.loads(out)
                    self.assertGreaterEqual(data["total_secrets"], len(self.lines))
                elif fmt == "github":
                    errors = [l for l in out.splitlines() if l.startswith("::error ")]
                    self.assertGreaterEqual(len(errors), len(self.lines))
                else:
                    m = re.search(r"Found (\d+) secrets", out)
                    self.assertTrue(m and int(m.group(1)) >= len(self.lines), out[-300:])


if __name__ == "__main__":
    unittest.main()
