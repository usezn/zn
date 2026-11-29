"""`zn-gate test` with no text runs the built-in self-test, the same list and summary as the npm `zn test`."""

import sys

import pytest

from zn_gate import cli
from zn_gate.selftest_vectors import TEST_VECTORS


def _run(monkeypatch, capsys, argv):
    monkeypatch.setattr(sys, "argv", ["zn-gate", *argv])
    rc = cli.main()
    out = capsys.readouterr()
    return rc, out.out, out.err


def test_vectors_match_the_npm_list_shape():
    attacks = [v for v in TEST_VECTORS if v[0] == "attack"]
    benign = [v for v in TEST_VECTORS if v[0] == "benign"]
    assert len(TEST_VECTORS) == 51
    assert len(attacks) == 26
    assert len(benign) == 25


def test_test_without_text_runs_the_self_test(monkeypatch, capsys):
    rc, out, _ = _run(monkeypatch, capsys, ["test"])
    assert "Running zn-gate v" in out
    assert "Self-Test Suite" in out
    assert "Engine: Local rules (the self-test never uses the network)" in out
    assert "Evaluating 51 curated test vectors (26 attacks + 25 benign developer scenarios)" in out
    assert "Summary" in out and "vectors passed" in out
    assert "False Positives :" in out
    assert "Average Latency :" in out
    for _, _, label in TEST_VECTORS:
        assert label in out
    assert rc == (0 if "ALL TESTS PASSED" in out else 1)


def test_test_without_text_rejects_json(monkeypatch, capsys):
    rc, out, err = _run(monkeypatch, capsys, ["test", "--json"])
    assert rc == 2
    assert out == ""
    assert "--json needs the text to check" in err


def test_test_with_text_is_unchanged(monkeypatch, capsys):
    rc, out, _ = _run(monkeypatch, capsys, ["test", "git status"])
    assert "Verdict:" in out
    assert "Self-Test Suite" not in out
    assert rc in (0, 1)


@pytest.mark.parametrize("argv", [["test", "--json", "hello"]])
def test_test_with_text_and_json_still_prints_json(monkeypatch, capsys, argv):
    _, out, _ = _run(monkeypatch, capsys, argv)
    assert '"verdict"' in out
