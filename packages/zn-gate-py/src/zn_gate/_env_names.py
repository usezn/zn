"""Names zn reads, and what to say when a ZN_ variable or an option looks like a misspelling of one.

A variable or option that zn does not read is ignored, so a misspelled protection setting (ZN_BLOCK_TRUNCATE=1,
ZN_LOCALONLY=1, local_onlyy=True) used to be dropped in silence. This says so once, in the log, with the closest valid
name. Same names, rule and wording as lib/config-keys.js in the npm package. Nothing here changes a verdict.
"""

import logging
import os
from typing import Iterable, List, Mapping, Optional, Set

# The ZN_ variables a person can set (and the ones zn sets for its own processes), in both packages.
KNOWN_ENV = (
    "ZN_HOME", "ZN_API_KEY", "ZN_API_URL", "ZN_STAGE", "ZN_CLOUD", "ZN_CLOUD_API_KEY", "ZN_LOCAL_ONLY", "ZN_LONG_INPUT", "ZN_STATS",
    "ZN_STRICT", "ZN_VERBOSE", "ZN_BLOCK_TRUNCATED", "ZN_ALLOW_TRUNCATED", "ZN_HOOK_FAIL_MODE", "ZN_PACKAGE_CHECK", "ZN_EGRESS_CHECK",
    "ZN_BLOCK_DESTRUCTIVE", "ZN_MCP_PINNING", "ZN_NO_SECURE_STORE", "ZN_NPM_REGISTRY", "ZN_HOOK_VAULT_WAIT_MS", "ZN_HOOK_DIR",
    "ZN_KEYCHAIN_SERVICE", "ZN_KEYCHAIN_PATH", "ZN_KEYCHAIN_BACKEND", "ZN_TEAM_JOIN_TOKEN", "ZN_TEAM_TIMEOUT", "ZN_TEAM_NETWORK",
    "ZN_NO_COMPILE_CACHE", "ZN_SHIELD_LIMITS", "ZN_AGENT", "ZN_HOOK_EVENT", "ZN_HOOK_ACK", "ZN_RUNNER", "ZN_NODE", "ZN_LOADER",
)

# The keyword options of zn_gate.analyze that name a setting.
ANALYZE_OPTIONS = ("api_key", "endpoint", "timeout", "local_only", "long_input", "stage", "api_url")

_SAID: Set[str] = set()
_ENV_CHECKED = False


def _distance(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i]
        for j in range(1, len(b) + 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (0 if a[i - 1] == b[j - 1] else 1)))
        prev = cur
    return prev[len(b)]


def closest(name: str, names: Iterable[str]) -> Optional[str]:
    """The name in `names` closest to `name` (case ignored), or None when none is within two edits (one for short names)."""
    lower = name.lower()
    limit = 1 if len(lower) <= 4 else 2
    best: Optional[str] = None
    best_d = limit + 1
    for n in names:
        d = _distance(lower, n.lower())
        if d < best_d:
            best, best_d = n, d
    return best


def _closest_env(name: str) -> Optional[str]:
    """The ZN_ name closest to `name`. Stricter than closest(): other tools use the ZN_ prefix, so only one edit away counts,
    or two edits for a long name (a swapped pair of letters)."""
    lower = name.lower()
    best: Optional[str] = None
    best_d = 3
    for n in KNOWN_ENV:
        d = _distance(lower, n.lower())
        if (d <= 1 or (d == 2 and len(n) >= 12)) and d < best_d:
            best, best_d = n, d
    return best


def env_notes(env: Mapping[str, str]) -> List[str]:
    """Notes for ZN_ variable names that look like a misspelling of one zn reads, and for a ZN_CLOUD value that is not read as on."""
    notes = []
    for name in env:
        if name.startswith("ZN_") and name not in KNOWN_ENV:
            near = _closest_env(name)
            if near:
                notes.append("%s is not a variable zn reads, so it has no effect. Did you mean %s?" % (name, near))
    cloud = env.get("ZN_CLOUD")
    if cloud not in (None, "", "0", "1"):
        notes.append("ZN_CLOUD is set to \"%s\", but only ZN_CLOUD=1 turns the optional cloud check on, so it is off." % cloud[:20])
    return notes


def _say(line: str) -> None:
    if line in _SAID:
        return
    _SAID.add(line)
    logging.getLogger("zn_gate").warning("zn_gate: %s", line)


def warn_env_once(env: Optional[Mapping[str, str]] = None) -> None:
    """Says each misspelled-name note once per process. Never raises."""
    global _ENV_CHECKED
    if _ENV_CHECKED:
        return
    _ENV_CHECKED = True
    try:
        for note in env_notes(os.environ if env is None else env):
            _say(note)
    except Exception:  # a note must never change a verdict
        pass


def warn_options(names: Iterable[str]) -> None:
    """Says once when a keyword option of analyze() looks like a misspelling of one it reads. Other unknown options stay ignored."""
    try:
        for name in names:
            if name in ANALYZE_OPTIONS:
                continue
            near = closest(name, ANALYZE_OPTIONS)
            if near:
                _say("the option %s is not one analyze() reads, so it is ignored. Did you mean %s?" % (name, near))
    except Exception:
        pass


def _reset_for_tests() -> None:
    global _ENV_CHECKED
    _SAID.clear()
    _ENV_CHECKED = False
