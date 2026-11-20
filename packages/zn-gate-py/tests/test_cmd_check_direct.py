"""cmd_check called directly with a fake args object (not through main)."""
import argparse
import json

import pytest

from zn_gate import cli
from zn_gate.guard import GuardBlockError
from zn_gate.rules import Assessment
from zn_gate.shell_names import npx_name

FAKE = "AKIA" + "ZNTESTFAKE" + "000000"


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("ZN_HOME", str(tmp_path / ".zn"))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    return tmp_path


def _block(path):
    raise GuardBlockError(
        Assessment(verdict="block", confidence=1.0, rule="test:forced", reason="forced"), "read_file"
    )


def _plain_read(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def _run(capsys, args=None):
    code = cli.cmd_check(args if args is not None else argparse.Namespace(command="check"))
    out = capsys.readouterr()
    return code, out.out, out.err


def test_clean_run_passes_and_masks_the_fake_secret(home, capsys):
    code, out, err = _run(capsys)
    assert code == 0, out
    assert "PASS  fake secret: redacted -> " in out
    assert "rule: secret:aws_access_key" in out
    assert "PASS  benign text: passed unchanged" in out
    assert any(line.startswith("OK:") for line in out.splitlines())
    assert npx_name() + " -y zn-gate check" in out
    assert FAKE not in out + err
    assert err == ""


def test_secret_blocked_by_the_guard_counts_as_pass(home, capsys, monkeypatch):
    def reader():
        def read_file(path):
            if path.endswith("fake.env"):
                _block(path)
            return _plain_read(path)
        return read_file

    monkeypatch.setattr(cli, "_guarded_reader", reader)
    code, out, _ = _run(capsys)
    assert code == 0, out
    assert "PASS  fake secret: blocked by the guard (rule: secret:aws_access_key)" in out
    assert "OK:" in out
    assert FAKE not in out


def test_secret_let_through_fails(home, capsys, monkeypatch):
    monkeypatch.setattr(cli, "_guarded_reader", lambda: _plain_read)
    code, out, _ = _run(capsys)
    assert code == 1
    assert "FAIL  fake secret: the guard let it through" in out
    assert "pip install -U zn-gate" in out
    assert "NOT OK: the Python guard did not behave as expected." in out
    assert FAKE not in out


def test_benign_text_blocked_fails(home, capsys, monkeypatch):
    monkeypatch.setattr(cli, "_guarded_reader", lambda: _block)
    code, out, _ = _run(capsys)
    assert code == 1
    assert "PASS  fake secret: blocked by the guard" in out
    assert "FAIL  benign text: blocked by mistake (test:forced)" in out
    assert "NOT OK" in out


def test_check_that_cannot_run_reports_the_error_type(home, capsys, monkeypatch):
    def broken():
        raise RuntimeError("no reader")

    monkeypatch.setattr(cli, "_guarded_reader", broken)
    code, out, _ = _run(capsys)
    assert code == 1
    assert "FAIL  the check could not run: RuntimeError" in out
    assert "no reader" not in out
    assert "NOT OK" in out


def test_json_flag_on_args_is_ignored_and_output_stays_text(home, capsys):
    code, out, _ = _run(capsys, argparse.Namespace(command="check", json=True))
    assert code == 0
    with pytest.raises(ValueError):
        json.loads(out)
    assert "OK:" in out


def test_args_without_any_input_fields_still_run(home, capsys):
    code, out, _ = _run(capsys, argparse.Namespace())
    assert code == 0, out
    assert "OK:" in out


def test_nothing_is_written_to_home(home, capsys):
    _run(capsys)
    assert list(home.iterdir()) == []
