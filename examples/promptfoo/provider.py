"""promptfoo provider for this example.

promptfoo loads a Python provider from a file, so this file re-exports the
`call_api` function that ships with zn-gate (zn_gate.integrations.promptfoo).
"""
from zn_gate.integrations.promptfoo import call_api  # noqa: F401

__all__ = ["call_api"]
