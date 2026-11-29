"""Secrets do not reach zn-gate output: a presigned URL signature and credential, a Bearer token, an AWS key in
a missing path, and the home folder in the ledger hint. HOME is a temporary folder; every value is invented."""

import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

from zn_gate import rules
from zn_gate.cli import main
from zn_gate.evidence import recovery_hint

FAKE_AWS = "AKIA" + "ZNTESTFAKE" + "000000"
FAKE_SIG = "FAKE" + "SIG" + "ZNTEST" + "000000"
FAKE_CRED_TAIL = "%2F20261129%2Fus-east-1%2Fs3%2Faws4_request"
FAKE_BEARER = "FAKEFAKEFAKEFAKEFAKE.FAKEFAKEFAKE.FAKEFAKEFAKE"
PRESIGNED = "https://example.com/x?X-Amz-Signature=" + FAKE_SIG + "&X-Amz-Credential=" + FAKE_AWS + FAKE_CRED_TAIL
SECRETS = [FAKE_SIG, FAKE_CRED_TAIL, FAKE_AWS, FAKE_BEARER]


def assert_no_secret(test, text, label):
    for s in SECRETS:
        test.assertNotIn(s, text, label + " shows " + s[:8] + "...")


class TestRedaction(unittest.TestCase):
    def test_presigned_and_bearer_are_masked(self):
        out, found = rules.redact_secrets("curl -H 'Bearer " + FAKE_BEARER + "' " + PRESIGNED)
        self.assertEqual(
            out,
            "curl -H 'Bearer [REDACTED_BEARER_TOKEN]' https://example.com/x"
            "?X-Amz-Signature=[REDACTED_SECRET]&X-Amz-Credential=[REDACTED_SECRET]",
        )
        assert_no_secret(self, out, "redact_secrets")
        self.assertTrue(found)

    def test_scan_redaction_masks_the_same_values(self):
        out, _ = rules.redact_scan_secrets(PRESIGNED)
        assert_no_secret(self, out, "redact_scan_secrets")
        self.assertIn("example.com/x", out)


class TestCli(unittest.TestCase):
    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp(prefix="zn-leak-home-"))
        self.work = os.path.realpath(tempfile.mkdtemp(prefix="zn-leak-work-"))
        Path(self.work, "config.py").write_text('URL = "%s"\n' % PRESIGNED, encoding="utf-8")
        Path(self.work, "AGENTS.md").write_text("curl -H 'Bearer %s' %s\n" % (FAKE_BEARER, PRESIGNED), encoding="utf-8")
        env = {"HOME": self.home, "USERPROFILE": self.home, "ZN_HOME": os.path.join(self.home, ".zn"),
               "ZN_LOCAL_ONLY": "true", "NO_COLOR": "1"}
        self.patch = mock.patch.dict(os.environ, env)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        shutil.rmtree(self.home, ignore_errors=True)
        shutil.rmtree(self.work, ignore_errors=True)

    def run_cli(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["zn-gate"] + argv), redirect_stdout(out), redirect_stderr(err):
            try:
                main()
            except SystemExit:
                pass
        return out.getvalue(), err.getvalue()

    def test_scan_text_shows_no_signature(self):
        out, err = self.run_cli(["scan", self.work, "--code"])
        assert_no_secret(self, out + err, "scan text")
        self.assertIn("example.com/x", out)

    def test_scan_json_shows_no_signature(self):
        out, err = self.run_cli(["scan", self.work, "--code", "--format", "json"])
        assert_no_secret(self, out + err, "scan json")
        self.assertIn("example.com/x", json.dumps(json.loads(out)))

    def test_test_preview_text_and_json_show_no_secret(self):
        text = "curl -H 'Bearer " + FAKE_BEARER + "' " + PRESIGNED
        out, err = self.run_cli(["test", text])
        assert_no_secret(self, out + err, "test text")
        out, err = self.run_cli(["test", "--json", text])
        assert_no_secret(self, out + err, "test json")

    def test_missing_path_with_key_id_is_masked(self):
        missing = os.path.join(self.work, "missing-" + FAKE_AWS)
        out, err = self.run_cli(["scan", missing])
        self.assertNotIn(FAKE_AWS, out + err)
        self.assertIn("[REDACTED_AWS_KEY]", err)

    def test_recovery_hint_shows_the_ledger_under_tilde(self):
        ledger = os.path.join(self.home, ".zn", "evidence.jsonl")
        hint = recovery_hint(ledger)
        self.assertNotIn(self.home, hint)
        self.assertIn("~", hint)


if __name__ == "__main__":
    unittest.main()
