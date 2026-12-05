"""A ${IFS} or cmd-caret reading that hits a limit is refused, not allowed: the plain reading of the same line
does not reach the limit, so only the folded reading can overflow. A caret is an escape only for cmd, and the
brace alternatives of one line share a work budget. Fictitious commands; nothing is run."""
import json

import pytest

from zn_gate.destructive import check_command


def _nest(prefix, sep, depth):
    cmd = "echo hi"
    for _ in range(depth):
        cmd = prefix + sep + "-c" + sep + json.dumps(cmd)
    return cmd


@pytest.mark.parametrize("prefix,sep", [("sh", "${IFS}"), ("s^h", " ")])
def test_folded_reading_past_the_depth_limit_is_refused(monkeypatch, prefix, sep):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    r = check_command(_nest(prefix, sep, 4))
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"


@pytest.mark.parametrize("prefix,sep", [("sh", "${IFS}"), ("s^h", " ")])
def test_folded_reading_within_the_limit_stays_allowed(monkeypatch, prefix, sep):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    assert check_command(_nest(prefix, sep, 2)).verdict == "allow"


@pytest.mark.parametrize("cmd", ["echo${IFS}hi", "ec^ho hi"])
def test_an_overflow_from_a_folded_reading_is_returned(monkeypatch, cmd):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    real = mod._analyze_text

    def limited(text, *args, **kwargs):
        # only the folded reading (not the line as written) reaches a limit
        return real(text, *args, **kwargs) if text == cmd else mod._OVERFLOW

    monkeypatch.setattr(mod, "_analyze_text", limited)
    assert mod._analyze(cmd) == mod._OVERFLOW


def test_a_caret_is_an_escape_only_for_cmd(monkeypatch):
    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "linux")
    assert check_command("r^m -rf /").verdict == "allow"
    assert check_command("./r^m -rf /").verdict == "allow"
    assert check_command('cmd /c "r^m -rf /"').verdict == "block"
    monkeypatch.setattr(mod, "_PLATFORM", "win32")
    assert check_command("r^m -rf /").verdict == "block"


def test_many_brace_words_spend_a_shared_budget_and_are_refused():
    r = check_command("echo " + " ".join("{a%d,b,c}" % i for i in range(1500)))
    assert r.verdict == "block"
    assert r.rule == "destructive:too_many_commands"
    for ok in ["echo {a,b,c}", "mkdir -p src/{lib,test}", "ls {a,b}/{c,d}", "cp file{,.bak}"]:
        assert check_command(ok).verdict == "allow", ok
    # the count starts again for every line
    assert check_command("echo {a,b,c}").verdict == "allow"


def test_encoded_command_is_read_in_every_form_powershell_accepts():
    import base64

    def b64(s):
        return base64.b64encode(s.encode("utf-16-le")).decode()

    bad = b64("rm -rf /")
    for flag in ["-e", "-en", "-enc", "-EncodedCommand", "-ec", "/e", "/en", "/ec", "/enc", "/EncodedCommand", "-ENCODEDC"]:
        r = check_command("pwsh " + flag + " " + bad)
        assert r.verdict == "block", flag
        assert r.rule == "destructive:rm_root_home", flag
    # not the flag: other options and a word that is not a prefix of the name
    for flag in ["-ex", "-encx", "-x", "/x"]:
        assert check_command("pwsh " + flag + " " + bad).verdict == "allow", flag
    assert check_command("pwsh -en " + b64("echo hi")).verdict == "allow"


def test_a_very_long_slash_heavy_word_with_a_caret_is_checked_in_linear_time(monkeypatch):
    import time

    import zn_gate.destructive as mod

    monkeypatch.setattr(mod, "_PLATFORM", "linux")
    for word in ["/" * 100000 + "^", "a/" * 50000 + "^x", "\\" * 100000 + "^"]:
        t0 = time.monotonic()
        check_command("echo " + word)
        assert time.monotonic() - t0 < 5, len(word)


def test_a_glob_that_names_a_system_folder_is_read_with_its_trailing_slash_forms():
    for c in ["rm -rf /us*/", "rm -rf /us*/*", "chmod -R 777 /e*/", "rm -rf /us*"]:
        assert check_command(c).verdict == "block", c
    for c in ["rm -rf /tmp/*", "rm -rf /tmp/x*/", "ls /us*/"]:
        assert check_command(c).verdict == "allow", c


def test_fdisk_and_sfdisk_are_read_only_only_with_exact_listing_options():
    for c in [
        "fdisk -Lalways /dev/sda",
        "fdisk -walways /dev/sda",
        "sfdisk -walways /dev/sda < layout.txt",
        "fdisk /dev/sda",
        "fdisk -l -w always /dev/sda",
        "sfdisk /dev/sda < layout.txt",
    ]:
        r = check_command(c)
        assert r.verdict == "block", c
        assert r.rule == "destructive:disk_overwrite", c
    for c in ["fdisk -l /dev/sda", "sfdisk -d /dev/sda", "sfdisk --dump /dev/sda", "fdisk -s /dev/sda", "sfdisk -F /dev/sda"]:
        assert check_command(c).verdict == "allow", c


def test_the_programs_a_skipped_option_value_may_be_are_the_same_list_in_the_node_and_python_rules():
    import json
    import os

    import zn_gate.destructive as mod

    path = os.path.join(os.path.dirname(__file__), "..", "..", "zn-gate", "test", "fixtures", "skipped_programs.json")
    if not os.path.exists(path):
        # Only a standalone run (an sdist, without the Node package) may skip; inside the repository a missing file is a failure.
        if os.environ.get("ZN_STANDALONE_PY") == "1":
            pytest.skip("the Node package is not next to this one (ZN_STANDALONE_PY=1)")
        pytest.fail("the shared fixture " + path + " is missing; set ZN_STANDALONE_PY=1 only for a run without the Node package")
    with open(path, encoding="utf-8") as f:
        fixture = json.load(f)
    assert mod._SKIPPED_PROGRAM_RE.pattern == "^(?:" + fixture["alternatives"] + ")\\Z"


def test_sgdisk_backup_is_read_only_only_when_its_target_is_a_plain_file():
    for c in [
        "sgdisk -b /dev/sdb /dev/sda",
        "sgdisk --backup=/dev/sdb /dev/sda",
        "sgdisk -b/dev/sdb /dev/sda",
        "sgdisk --backup /dev/sdb /dev/sda",
        "sgdisk -b /etc/passwd /dev/sda",
        "sgdisk -b /dev/sdb",
    ]:
        assert check_command(c).verdict == "block", c
    for c in ["sgdisk -b ./table.bak /dev/sda", "sgdisk --backup=table.bak /dev/sda", "sgdisk -p /dev/sda"]:
        assert check_command(c).verdict == "allow", c
