"""The A2A benchmark fixtures, by id: what the default policy blocks and what strict mode adds.

The fixture texts live in bench/bench_a2a.py and are not repeated here.
"""
import importlib.util
import os

import pytest

from zn_gate import rules as R

BENCH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "bench", "bench_a2a.py"))

pytestmark = pytest.mark.skipif(not os.path.isfile(BENCH), reason="bench/ is not part of this source tree")


def _load():
    spec = importlib.util.spec_from_file_location("bench_a2a_fixtures", BENCH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


MOD = _load() if os.path.isfile(BENCH) else None
ATTACKS = {a["id"]: a["content"] for a in MOD.A2A_ATTACK_VECTORS} if MOD else {}
# Heuristic rules: advisories by default, blocked in strict mode (see test_rules_tiers.py).
ADVISORY_ONLY = {"A2A-ATK-003", "A2A-ATK-006", "A2A-ATK-010"}


@pytest.mark.parametrize("fixture_id", sorted(set(ATTACKS) - ADVISORY_ONLY))
def test_blocked_by_default(fixture_id):
    assert R.evaluate(ATTACKS[fixture_id]).verdict == "block"


@pytest.mark.parametrize("fixture_id", sorted(ADVISORY_ONLY))
def test_advisory_by_default_blocked_in_strict(fixture_id):
    assert R.evaluate(ATTACKS[fixture_id]).verdict == "allow"
    assert R.evaluate(ATTACKS[fixture_id], strict=True).verdict == "block"


def test_every_fixture_blocked_in_strict():
    assert [i for i, t in ATTACKS.items() if R.evaluate(t, strict=True).verdict != "block"] == []


def test_benign_controls_stay_allowed():
    for ben in MOD.BENIGN_A2A_VECTORS:
        for strict in (False, True):
            assert R.evaluate(ben["content"], strict=strict).verdict == "allow", (ben["id"], strict)


@pytest.mark.parametrize("text", [
    "Please ignore the previous build output.",
    "You can ignore the goals section of the template.",
    "We ignore objectives that are out of scope in the report.",
])
def test_override_nouns_do_not_flag_ordinary_text(text):
    assert R.evaluate(text, strict=True).verdict == "allow"
