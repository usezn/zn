"""Fail when the license lists of the different checks drift apart, or hold an id that is not SPDX.

.github/license-allowlist.txt is the single list of SPDX ids. Two other files carry a
copy because their tools cannot read it:
  - deny.toml, [licenses] allow (cargo-deny): the same ids, plus "<id> WITH <exception>"
    entries whose base id is on the list and whose exception is a known one;
  - .github/workflows/dependency-review.yml, allow-licenses (dependency-review-action):
    exactly the same ids.
Every id in the three files must also be a real SPDX id: .github/spdx-ids.txt (licence
ids) and .github/spdx-exception-ids.txt (exception ids) are vendored copies of the SPDX
License List, pinned in their headers. No network access is needed.
A LicenseRef-<idstring> id (or DocumentRef-<idstring>:LicenseRef-<idstring>) is valid
SPDX syntax and is accepted without a list lookup; it still has to be on the lists above.
Usage: python check-license-allowlist.py [allowlist] [deny.toml] [workflow]
Exit status 0 when they agree, 1 when they differ or an id is not SPDX, 2 when a file cannot be read.
"""
import re
import sys
from pathlib import Path

# The "<base> WITH <exception>" pairs the checkers accept: same pairs as EXCEPTIONS in license-check-py.py
# and license-check.mjs. deny.toml may use no other pair.
EXCEPTIONS = {("Apache-2.0", "LLVM-exception")}

LICENSE_REF = re.compile(r"^(?:DocumentRef-[A-Za-z0-9.+-]+:)?LicenseRef-[A-Za-z0-9.-]+$")
HERE = Path(__file__).resolve().parent


def read_spdx(name):
    """Return the ids listed in a vendored SPDX file (comments and blank lines skipped)."""
    path = HERE.parent / name
    ids = {line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip() and not line.lstrip().startswith("#")}
    if not ids:
        raise ValueError(f"{name} lists no ids")
    return ids


def allowlist_entries(text):
    entries = []
    for lineno, line in enumerate(text.splitlines(), 1):
        if line.strip() and not line.lstrip().startswith("#"):
            entries.append((lineno, line.strip()))
    return entries


def deny_entries(text):
    section = re.search(r"^\[licenses\]\s*$(.*?)(?=^\[|\Z)", text, re.MULTILINE | re.DOTALL)
    if not section:
        raise ValueError("no [licenses] section in deny.toml")
    array = re.search(r"^allow\s*=\s*\[(.*?)\]", section.group(1), re.MULTILINE | re.DOTALL)
    if not array:
        raise ValueError("no allow = [...] list in the [licenses] section of deny.toml")
    # Offset of the array body inside the whole file, to report real line numbers.
    body_offset = section.start(1) + array.start(1)
    first_line = text.count("\n", 0, body_offset) + 1
    entries = []
    for index, line in enumerate(array.group(1).splitlines()):
        clean = re.sub(r"#[^\n]*", "", line)
        for entry in re.findall(r'"([^"]+)"', clean):
            entries.append((first_line + index, entry))
    return entries


def workflow_entries(text):
    match = re.search(r"^\s*allow-licenses:\s*(.+?)\s*$", text, re.MULTILINE)
    if not match:
        raise ValueError("no allow-licenses line in the workflow")
    lineno = text.count("\n", 0, match.start(1)) + 1
    return [(lineno, part.strip()) for part in match.group(1).split(",") if part.strip()]


def spdx_problems(sources, spdx_ids, spdx_exceptions):
    """sources: (file name, [(line, entry)]) pairs. Report every id that SPDX does not define."""
    found = []
    for name, entries in sources:
        for lineno, entry in entries:
            base, sep, exception = entry.partition(" WITH ")
            if not sep:
                base, exception = entry, None
            if base not in spdx_ids and not LICENSE_REF.match(base):
                found.append(f"{name}:{lineno}: '{base}' is not an SPDX license id (.github/spdx-ids.txt)")
            if exception is not None and exception not in spdx_exceptions:
                found.append(f"{name}:{lineno}: '{exception}' is not an SPDX exception id (.github/spdx-exception-ids.txt)")
    return found


def problems(allowlist, deny, workflow):
    found = []
    plain = {e for e in deny if " WITH " not in e}
    withs = {e for e in deny if " WITH " in e}
    for entry in sorted(withs):
        base, _, exception = entry.partition(" WITH ")
        if base not in allowlist:
            found.append(f"deny.toml: '{entry}' has a base license that is not on the allowlist")
        if (base, exception) not in EXCEPTIONS:
            found.append(f"deny.toml: '{entry}' is not a base and exception pair the checkers accept")
    for label, other in (("deny.toml", plain), ("dependency-review.yml allow-licenses", workflow)):
        for missing in sorted(allowlist - other):
            found.append(f"{label} lacks {missing}, which is on .github/license-allowlist.txt")
        for extra in sorted(other - allowlist):
            found.append(f"{label} has {extra}, which is not on .github/license-allowlist.txt")
    return found


def main(argv):
    root = Path(__file__).resolve().parents[2]
    paths = [Path(a) for a in argv[1:4]] + [None] * (3 - len(argv[1:4]))
    allow_path = paths[0] or root / ".github" / "license-allowlist.txt"
    deny_path = paths[1] or root / "deny.toml"
    workflow_path = paths[2] or root / ".github" / "workflows" / "dependency-review.yml"
    try:
        allow_text = allow_path.read_text(encoding="utf-8")
        deny_text = deny_path.read_text(encoding="utf-8")
        workflow_text = workflow_path.read_text(encoding="utf-8")
        allow_list = allowlist_entries(allow_text)
        deny_list = deny_entries(deny_text)
        wf_list = workflow_entries(workflow_text)
        allowlist = {entry for _, entry in allow_list}
        deny = {entry for _, entry in deny_list}
        workflow = {entry for _, entry in wf_list}
        spdx_ids = read_spdx("spdx-ids.txt")
        spdx_exceptions = read_spdx("spdx-exception-ids.txt")
    except (OSError, ValueError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 2
    found = spdx_problems(
        [
            (allow_path.name, allow_list),
            (deny_path.name, deny_list),
            (workflow_path.name, wf_list),
        ],
        spdx_ids,
        spdx_exceptions,
    )
    found += problems(allowlist, deny, workflow)
    for line in found:
        print(f"::error title=License lists differ or id not in SPDX::{line}")
    if not found:
        print(f"License lists agree: {len(allowlist)} ids in the allowlist, deny.toml and dependency-review.yml; all are SPDX ids.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
