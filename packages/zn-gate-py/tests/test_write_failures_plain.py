"""A write that fails (file size limit, full disk, no permission) is told in plain words with the next
step, for the evidence log and for the check's test files. The failure is injected; nothing here fills
a disk. The npm package says the same (test/write_failures_plain.test.js)."""

import errno
import os

import pytest

from zn_gate import cli, evidence
from zn_gate.evidence import log_evidence, write_failure

EVENT = {"agent": "langchain-agent", "tool_name": "bash", "payload": "echo hello", "verdict": "ALLOW"}


def test_write_failure_reason_and_next_step():
    assert write_failure(errno.EFBIG, platform="linux") == (
        "the file is larger than this system allows",
        "Raise the file size limit for your account (ulimit -f), then run the command again.",
    )
    # ulimit does not exist on Windows: the next step there is about the drive.
    why, step = write_failure(errno.EFBIG, platform="win32")
    assert why == "the file is larger than this system allows"
    assert "ulimit" not in step and "ZN_HOME" in step
    assert write_failure(errno.ENOSPC)[0] == "the disk is full"
    assert write_failure(errno.EACCES)[0] == "permission denied"
    assert write_failure(errno.EROFS)[0] == "the disk is read-only"
    assert write_failure(errno.EIO, "Input/output error") == ("Input/output error", "")


def test_evidence_log_says_why_it_could_not_be_written(tmp_path, monkeypatch, capsys):
    file = str(tmp_path / "evidence.jsonl")
    monkeypatch.setattr(evidence, "_last_write_warn", None)

    def fail(*args, **kwargs):
        raise OSError(errno.EFBIG, "File too large")

    monkeypatch.setattr(evidence, "_open_for_append", fail)
    assert log_evidence(EVENT, file) is None
    err = capsys.readouterr().err
    assert f"cannot write to the evidence log {file} (the file is larger than this system allows)." in err
    # The next step is the one for this system (ulimit -f off Windows, the drive on Windows).
    assert "Events are not being recorded; the log is left as it is. " + write_failure(errno.EFBIG)[1] in err
    assert "File too large" not in err


def test_check_names_the_temporary_folder_and_next_step(tmp_path, monkeypatch, capsys):
    real_open = open

    def fake_open(path, *args, **kwargs):
        if os.path.basename(str(path)) == "fake.env":
            raise OSError(errno.ENOSPC, "No space left on device", str(path))
        return real_open(path, *args, **kwargs)

    import tempfile

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr("builtins.open", fake_open)
    assert cli.cmd_check(object()) == 1
    err = capsys.readouterr().err
    assert "the check could not write its test files in the temporary folder " in err
    # The message names the temporary folder itself (as Node does with os.tmpdir()), not the
    # per-run zn-gate-check-* subfolder, which is already deleted when it prints.
    assert f"in the temporary folder {tmp_path} (" in err
    assert "zn-gate-check-" not in err
    assert "(the disk is full). Free some space, then run the command again." in err
    assert "ENOSPC" not in err and "No space" not in err


def test_check_finds_the_real_reason_behind_no_usable_temporary_directory(tmp_path, monkeypatch, capsys):
    import tempfile

    def no_temp(*args, **kwargs):
        raise FileNotFoundError(errno.ENOENT, "No usable temporary directory found in ['/x']")

    def fake_mkstemp(*args, **kwargs):
        raise OSError(errno.EFBIG, "File too large", str(kwargs.get("dir")))

    monkeypatch.setattr(tempfile, "TemporaryDirectory", no_temp)
    monkeypatch.setattr(tempfile, "mkstemp", fake_mkstemp)
    monkeypatch.setenv("TMPDIR", str(tmp_path))
    assert cli.cmd_check(object()) == 1
    err = capsys.readouterr().err
    assert f"in the temporary folder {tmp_path} (the file is larger than this system allows)." in err
    assert "FileNotFoundError" not in err


def _no_temp_dir(monkeypatch, tmp_path):
    import tempfile

    def no_temp(*args, **kwargs):
        raise FileNotFoundError(errno.ENOENT, "No usable temporary directory found in ['/x']")

    monkeypatch.setattr(tempfile, "TemporaryDirectory", no_temp)
    monkeypatch.setenv("TMPDIR", str(tmp_path))


@pytest.mark.skipif(os.name == "nt", reason="symlinks need privileges on Windows")
def test_check_probe_leaves_a_planted_predictable_path_untouched(tmp_path, monkeypatch, capsys):
    victim = tmp_path / "victim.txt"
    victim.write_text("keep me", encoding="ascii")
    planted_link = tmp_path / (".zn-gate-probe-%d" % os.getpid())
    planted_link.symlink_to(victim)
    _no_temp_dir(monkeypatch, tmp_path)
    cli.cmd_check(object())
    capsys.readouterr()
    assert victim.read_text(encoding="ascii") == "keep me"
    assert planted_link.is_symlink()


def test_check_probe_leaves_a_planted_file_untouched(tmp_path, monkeypatch, capsys):
    planted = tmp_path / (".zn-gate-probe-%d" % os.getpid())
    planted.write_text("keep me", encoding="ascii")
    _no_temp_dir(monkeypatch, tmp_path)
    cli.cmd_check(object())
    capsys.readouterr()
    assert planted.read_text(encoding="ascii") == "keep me"


def test_check_probe_is_removed_after_a_successful_write(tmp_path, monkeypatch, capsys):
    import tempfile

    created = []
    real_mkstemp = tempfile.mkstemp

    def spy(*args, **kwargs):
        fd, path = real_mkstemp(*args, **kwargs)
        created.append(path)
        return fd, path

    monkeypatch.setattr(tempfile, "mkstemp", spy)
    _no_temp_dir(monkeypatch, tmp_path)
    exc = FileNotFoundError(errno.ENOENT, "No usable temporary directory found in ['/x']")
    message = cli._check_temp_failure(exc)
    assert len(created) == 1
    assert os.path.dirname(created[0]) == str(tmp_path)
    assert os.path.basename(created[0]).startswith(".zn-gate-probe-")
    assert not os.path.exists(created[0])
    assert "the check could not write its test files in the temporary folder" in message


def test_file_size_limit_on_windows_does_not_mention_ulimit():
    why, nxt = write_failure(errno.EFBIG, platform="win32")
    assert why == "the file is larger than this system allows"
    assert "ulimit" not in nxt
    assert "ZN_HOME" in nxt
    assert "ulimit" in write_failure(errno.EFBIG, platform="linux")[1]
