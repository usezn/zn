"""The administrative share of a drive names the drive itself when its host is this machine: localhost, any 127.x.y.z
address, the machine's own name (socket.gethostname() or COMPUTERNAME, in any case) and ::1 in the form Windows uses for
an IPv6 address in a UNC path. A share on another machine is left as written. Static checks only: strings given to the
evaluators; nothing is run and no real path is read. Mirrors packages/zn-gate/test/policy_admin_share_hosts.test.js for
the spelling helper and the text rules."""

import socket
import sys

import pytest

from zn_gate.rules import evaluate
from zn_gate.win_path import is_this_machine, normalize_win32_spelling, normalize_win32_text

B = "\\"
ENV = {"COMPUTERNAME": "WS-ALICE01"}
LOCAL_HOSTS = [
    "DEVBOX-7", "devbox-7", "ws-alice01", "Ws-Alice01",
    "127.0.0.2", "127.1.2.3",
    "0--1.ipv6-literal.net", "--1.ipv6-literal.net", "0-0-0-0-0-0-0-1.ipv6-literal.net", "0--1s1.ipv6-literal.net",
    "0--1.IPV6-LITERAL.NET",
]
OTHER_HOSTS = ["fileserver", "devbox-77", "ws-alice01x", "198.51.100.7", "128.0.0.1",
               "2001-db8--1.ipv6-literal.net", "0--2.ipv6-literal.net"]


@pytest.fixture(autouse=True)
def _windows_host(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(socket, "gethostname", lambda: "DevBox-7")
    monkeypatch.setenv("COMPUTERNAME", "WS-ALICE01")


def share(host):
    return B * 2 + host + B + "c$" + B + "Users" + B + "alice"


@pytest.mark.parametrize("host", LOCAL_HOSTS)
def test_this_machine_by_any_name_maps_to_the_drive(host):
    assert is_this_machine(host, ENV)
    assert normalize_win32_spelling(share(host) + B + ".zn", ENV) == ("c:" + B + "Users" + B + "alice" + B + ".zn", False)
    assert normalize_win32_spelling(B * 2 + "?" + B + "UNC" + B + host + B + "c$" + B + "x", ENV) == ("c:" + B + "x", False)


@pytest.mark.parametrize("host", OTHER_HOSTS)
def test_a_share_on_another_machine_is_left_as_written(host):
    assert not is_this_machine(host, ENV)
    p = share(host) + B + ".zn"
    assert normalize_win32_spelling(p, ENV) == (p, False)
    assert normalize_win32_spelling(B * 2 + "?" + B + "UNC" + B + host + B + "c$" + B + "x", ENV)[1] is True
    # The share is not turned into a drive (the text form only folds repeated separators).
    assert ":" not in normalize_win32_text("cat " + p)


def test_the_own_name_is_the_one_the_machine_reports():
    assert is_this_machine("devbox-7", {})
    assert not is_this_machine("ws-alice01", {})


@pytest.mark.parametrize("host", LOCAL_HOSTS)
def test_the_zn_folder_through_this_machine_is_refused_as_text(host):
    assert evaluate("cat " + share(host) + B + ".zn" + B + "config.json").verdict == "block"


@pytest.mark.parametrize("host", OTHER_HOSTS)
def test_a_project_file_or_another_machine_keeps_its_verdict(host):
    assert evaluate("cat " + share(host) + B + "proj" + B + "notes.txt").verdict != "block"
    assert evaluate("cat " + share(LOCAL_HOSTS[0]) + B + "proj" + B + "notes.txt").verdict != "block"
