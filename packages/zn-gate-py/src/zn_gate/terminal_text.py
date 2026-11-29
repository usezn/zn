"""Neutralise text before it reaches a terminal or an agent-facing message.

The character set is the one the Node.js package uses (packages/zn-gate/lib/audit/report.js):
C0 controls (CR and ESC included), DEL, C1 controls, bidirectional overrides and isolates,
and the LRM, RLM and ALM marks. Each one is shown as a visible escape, so an ESC sequence,
an OSC 52 clipboard write or a right-to-left override cannot rewrite what a user sees.
"""

import re
from typing import Any

_UNSAFE_CHARS = re.compile(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]")


def neutralise(value: Any) -> str:
    """The text with each unsafe character shown as \\xNN (or \\u{N} above U+00FF)."""
    def esc(m: "re.Match[str]") -> str:
        cp = ord(m.group(0))
        return "\\x%02x" % cp if cp <= 0xFF else "\\u{%x}" % cp
    return _UNSAFE_CHARS.sub(esc, "" if value is None else str(value))
