"""The Windows owner-only check gives the same decisions as the Node.js one on shared access lists.

packages/zn-gate/test/fixtures/winacl_parity_cases.json holds made-up SDDL strings; test/winacl_parity.test.js
keeps it true on the Node.js side. Here the Python port must parse each the same way and give the same list of
problems; there are no known differences left. Skipped when the monorepo fixtures are missing (for example when testing an sdist).
"""

import json
from pathlib import Path

import pytest

from zn_gate import _winacl as W

FILE = Path(__file__).resolve().parents[2] / "zn-gate" / "test" / "fixtures" / "winacl_parity_cases.json"

pytestmark = pytest.mark.skipif(not FILE.exists(), reason="needs the monorepo fixtures")

CASES = json.loads(FILE.read_text(encoding="utf-8"))["cases"] if FILE.exists() else []


def _local(case):
    loc = case.get("local_sids")
    return (lambda: loc) if loc else None


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_parse_matches_shared_vector(case):
    assert W._parse_sddl(case["sddl"]) == case["parse"]


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_problems_match_shared_vector(case):
    assert W.problems(case["sddl"], case["user_sid"], _local(case)) == case["problems"]


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_owner_problems_match_shared_vector(case):
    assert W.owner_problems(case["sddl"], case["user_sid"], _local(case)) == case["owner_problems"]


def test_no_local_sids_never_trusts_machine_aliases():
    me = "S-1-5-21-1111111111-2222222222-3333333333-500"
    assert W.owner_problems(f"O:LAG:SYD:P(A;;FA;;;{me})", me) == ["owner is LA"]

