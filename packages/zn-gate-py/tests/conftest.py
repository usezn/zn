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


# Every test runs with its own HOME and USERPROFILE (and no ZN_HOME, so the default <home>/.zn applies), so no test, and
# no Node or Python child it starts, reaches the account's real ~/.zn. A test that needs other values sets them itself.
import atexit  # noqa: E402
import shutil  # noqa: E402
import tempfile  # noqa: E402

_HERMETIC_ROOT = tempfile.mkdtemp(prefix="zn-pytest-")
atexit.register(shutil.rmtree, _HERMETIC_ROOT, True)
os.makedirs(os.path.join(_HERMETIC_ROOT, "home"), exist_ok=True)
os.environ["HOME"] = os.environ["USERPROFILE"] = os.path.join(_HERMETIC_ROOT, "home")
os.environ.pop("ZN_HOME", None)
