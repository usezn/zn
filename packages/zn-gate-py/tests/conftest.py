"""Ensure tests import the repo's zn_gate, not any installed copy."""
import pytest
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src'))


@pytest.fixture(autouse=True)
def _node_tools_present(monkeypatch):
    """The npx form of a next step is the default here, so existing expectations hold
    on machines without Node.js. Tests of the no-Node text switch the check off themselves."""
    monkeypatch.setattr("zn_gate.cli.node_available", lambda: True)
    monkeypatch.setattr("zn_gate.mcp_secrets.node_available", lambda: True)


@pytest.fixture(autouse=True)
def _openssl_time_for_busy_machines(monkeypatch):
    """The 1 s openssl limit fits a user's machine; a busy CI runner or a loaded test host can take longer to
    generate an ML-DSA-65 key, which made the signing tests skip or fail. Tests that check a timeout set their own."""
    monkeypatch.setattr("zn_gate.evidence_checkpoints.OPENSSL_TIMEOUT_S", 30.0)
