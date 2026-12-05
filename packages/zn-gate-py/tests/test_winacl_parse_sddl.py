"""Unit tests for the SDDL parser of the Windows folder permission check.

_parse_sddl is a pure string function, so these run on every system.
"""
from zn_gate._winacl import _parse_sddl

USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001"


def test_owner_flags_and_two_entries():
    sddl = f"O:{USER_SID}G:SYD:PAI(A;OICI;FA;;;{USER_SID})(D;ID;0x1200a9;;;WD)"
    acl = _parse_sddl(sddl)
    assert acl["owner"] == USER_SID
    assert acl["has_dacl"] is True
    assert acl["flags"] == "PAI"
    assert acl["aces"] == [
        {"type": "A", "flags": "OICI", "sid": USER_SID},
        {"type": "D", "flags": "ID", "sid": "WD"},
    ]


def test_owner_alias_is_read():
    assert _parse_sddl("O:BAD:P(A;;FA;;;SY)")["owner"] == "BA"


def test_sacl_part_is_not_read_as_entries():
    acl = _parse_sddl("O:SYD:P(A;;FA;;;SY)S:(AU;SA;FA;;;WD)")
    assert acl["aces"] == [{"type": "A", "flags": "", "sid": "SY"}]


def test_no_dacl_part():
    acl = _parse_sddl(f"O:{USER_SID}G:SY")
    assert acl["owner"] == USER_SID
    assert acl["has_dacl"] is False
    assert acl["flags"] == ""
    assert acl["aces"] == []


def test_empty_string():
    assert _parse_sddl("") == {"owner": None, "has_dacl": False, "flags": "", "aces": []}
