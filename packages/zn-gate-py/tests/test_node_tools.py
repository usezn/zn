"""node_available with shutil.which replaced by a fake, so the result never depends on what
is installed on the machine that runs the tests."""
import shutil

import pytest

from zn_gate.node_tools import node_available


def _fake_which(found, asked):
    """A stand-in for shutil.which that finds only the programs in `found` and records each name asked for."""
    def which(name, *args, **kwargs):
        asked.append(name)
        return "/example/bin/" + name if name in found else None
    return which


@pytest.mark.parametrize("found, expected", [
    pytest.param({"node"}, False, id="only-node"),
    pytest.param({"npx"}, False, id="only-npx"),
    pytest.param({"node", "npx"}, True, id="node-and-npx"),
])
def test_node_available_with_fake_which(monkeypatch, found, expected):
    asked = []
    monkeypatch.setattr(shutil, "which", _fake_which(found, asked))
    assert node_available() is expected
    assert asked
    assert set(asked) <= {"node", "npx"}


def test_node_available_looks_up_both_programs_when_node_is_found(monkeypatch):
    asked = []
    monkeypatch.setattr(shutil, "which", _fake_which({"node", "npx"}, asked))
    assert node_available() is True
    assert sorted(asked) == ["node", "npx"]
