"""Containment checks on a relative path (the result of os.path.relpath)."""

import os


def outside_rel(rel: str) -> bool:
    """True when rel leaves its base: it is the parent folder itself, starts with it as a whole segment, or is absolute.
    A name that merely begins with two dots ("..cache", "..foo/bar") is inside."""
    if rel == "..":
        return True
    seps = (os.sep, os.altsep) if os.altsep else (os.sep,)
    # A path that starts with a separator is rooted (absolute, or the root of the current drive on Windows): not inside.
    return any(rel.startswith((".." + s, s)) for s in seps) or os.path.isabs(rel)
