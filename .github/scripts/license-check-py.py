"""Compare the licenses of the Python package and its dependencies with the
SPDX allowlist. Informational: it always exits 0.

Reads the JSON that `pip-licenses --from=mixed --format=json` printed.
Usage: python license-check-py.py <pip-licenses.json> <allowlist file>
"""
import json
import os
import re
import sys
from pathlib import Path

# pip-licenses can print a classifier or a free-text name instead of an SPDX id.
# Keys are compared case-insensitively. Names that map to an id outside the
# allowlist (for example "Python Software Foundation License") stay in the
# table on purpose: the allowlist decides, this table only translates.
NAMES = {
    "MIT License": "MIT",
    "MIT": "MIT",
    "BSD License": "BSD-3-Clause",
    "BSD": "BSD-3-Clause",
    "3-Clause BSD License": "BSD-3-Clause",
    "BSD 3-Clause": "BSD-3-Clause",
    "BSD 3-Clause License": "BSD-3-Clause",
    "BSD-3-Clause License": "BSD-3-Clause",
    "New BSD License": "BSD-3-Clause",
    "2-Clause BSD License": "BSD-2-Clause",
    "BSD 2-Clause": "BSD-2-Clause",
    "BSD 2-Clause License": "BSD-2-Clause",
    "Simplified BSD License": "BSD-2-Clause",
    "Apache Software License": "Apache-2.0",
    "Apache License": "Apache-2.0",
    "Apache 2.0": "Apache-2.0",
    "Apache 2": "Apache-2.0",
    "Apache License 2.0": "Apache-2.0",
    "Apache License Version 2.0": "Apache-2.0",
    "Apache License, Version 2.0": "Apache-2.0",
    "Apache-2.0 License": "Apache-2.0",
    "ISC License (ISCL)": "ISC",
    "ISC License": "ISC",
    "Python Software Foundation License": "PSF-2.0",
    "PSF": "PSF-2.0",
    "PSFL": "PSF-2.0",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
}

# "WITH" exceptions accepted on one base license only: (base, exception) pairs.
# This mirrors the one documented entry, "Apache-2.0 WITH LLVM-exception", in
# deny.toml (and in the allowlist header). check-license-allowlist.py keeps
# the lists in step. An exception on any other base is flagged.
EXCEPTIONS = {("Apache-2.0", "LLVM-exception")}

# Vendored SPDX License List (.github/spdx-ids.txt, .github/spdx-exception-ids.txt,
# pinned version in their headers). An id must be on these lists, or be a
# LicenseRef-/DocumentRef- id (valid SPDX syntax), before the allowlist can accept it.
LICENSE_REF = re.compile(r"^(?:DocumentRef-[A-Za-z0-9.+-]+:)?LicenseRef-[A-Za-z0-9.-]+$")


def load_spdx(name):
    path = Path(__file__).resolve().parent.parent / name
    try:
        ids = {line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip() and not line.lstrip().startswith("#")}
    except OSError as err:
        sys.exit(f"error: cannot read {path}: {err}")
    if not ids:
        sys.exit(f"error: {path} lists no ids")
    return ids


SPDX_IDS = load_spdx("spdx-ids.txt")
SPDX_EXCEPTIONS = load_spdx("spdx-exception-ids.txt")


def known_license(lic):
    return lic in SPDX_IDS or LICENSE_REF.match(lic) is not None

# Operators: "AND" binds tighter than "OR"; ";" is how pip-licenses separates
# several licenses, and it counts as "OR". "WITH" attaches an exception to the
# id before it. Parentheses group.
#
# pip-licenses (--from=mixed) joins several licenses of one package with "; "
# (see pip-licenses' PackageInfo/format code: `"; ".join(...)`). A package
# that lists several licenses is usable under any one of them, so ";" is OR:
# "MIT; GPL-3.0" passes, because MIT alone is allowed.
TOKEN = re.compile(r"\(|\)|;|AND|OR|WITH|[^\s();]+")
NAME_PATTERNS = [
    (re.compile(r"(?<![\w.-])" + re.escape(name) + r"(?![\w.-])", re.IGNORECASE), spdx)
    for name, spdx in sorted(NAMES.items(), key=lambda kv: -len(kv[0]))
]


def load_allowed(path):
    with open(path, encoding="utf-8") as fh:
        return {line.strip() for line in fh if line.strip() and not line.lstrip().startswith("#")}


def parse_or(tokens, pos, allowed):
    value, pos = parse_and(tokens, pos, allowed)
    while pos < len(tokens) and tokens[pos] in ("OR", ";"):
        other, pos = parse_and(tokens, pos + 1, allowed)
        value = value or other
    return value, pos


def parse_and(tokens, pos, allowed):
    value, pos = parse_atom(tokens, pos, allowed)
    while pos < len(tokens) and tokens[pos] == "AND":
        other, pos = parse_atom(tokens, pos + 1, allowed)
        value = value and other
    return value, pos


def parse_atom(tokens, pos, allowed):
    if pos >= len(tokens) or tokens[pos] in ("AND", "OR", "WITH", ";", ")"):
        raise ValueError("expected a license id")
    if tokens[pos] == "(":
        value, pos = parse_or(tokens, pos + 1, allowed)
        if pos >= len(tokens) or tokens[pos] != ")":
            raise ValueError("missing )")
        return value, pos + 1
    base = tokens[pos]
    pos += 1
    if pos < len(tokens) and tokens[pos] == "WITH":
        if pos + 1 >= len(tokens) or tokens[pos + 1] in ("AND", "OR", ";", "(", ")", "WITH"):
            raise ValueError("expected an exception id after WITH")
        exception = tokens[pos + 1]
        ok = base in allowed and known_license(base) and (base, exception) in EXCEPTIONS and exception in SPDX_EXCEPTIONS
        return ok, pos + 2
    return base in allowed and known_license(base), pos


def exception_reasons(expr):
    # Explain each "<base> WITH <exception>" pair that EXCEPTIONS does not accept.
    text = expr.strip()
    for pattern, spdx in NAME_PATTERNS:
        text = pattern.sub(spdx, text)
    tokens = TOKEN.findall(text)
    reasons = []
    for i in range(len(tokens) - 2):
        base, exc = tokens[i], tokens[i + 2]
        if tokens[i + 1] != "WITH" or exc in ("AND", "OR", "WITH", ";", "(", ")"):
            continue
        if (base, exc) in EXCEPTIONS:
            continue
        bases = sorted(b for b, e in EXCEPTIONS if e == exc)
        if bases:
            reasons.append(f"exception {exc} is only allowed with {', '.join(bases)}")
        else:
            reasons.append(f"exception {exc} is not allowed")
    return reasons


def is_allowed(expr, allowed):
    # Map classifier and free-text names first: some contain parentheses or
    # commas of their own. Longest names go first, and an id such as
    # "BSD-3-Clause" is never rewritten by the shorter name "BSD".
    text = expr.strip()
    for pattern, spdx in NAME_PATTERNS:
        text = pattern.sub(spdx, text)
    tokens = TOKEN.findall(text)
    try:
        value, pos = parse_or(tokens, 0, allowed)
    except ValueError:
        return False  # anything we cannot read is flagged
    return pos == len(tokens) and value


def main():
    with open(sys.argv[1], encoding="utf-8") as fh:
        rows = json.load(fh)
    allowed = load_allowed(sys.argv[2])
    findings = [r for r in rows if not is_allowed(r["License"], allowed)]
    lines = [
        f"### PyPI package and dependencies: {len(rows)} package(s), {len(findings)} outside the allowlist",
        "",
        "| Package | Version | License | Status |",
        "|---|---|---|---|",
    ]
    for r in rows:
        status = "ok" if is_allowed(r["License"], allowed) else "review"
        lines.append(f"| {r['Name']} | {r['Version']} | {r['License']} | {status} |")
    out = "\n".join(lines) + "\n"
    print(out)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(out)
    for r in findings:
        print(f"::warning title=License outside the allowlist::{r['Name']}=={r['Version']} is {r['License']}")
        for reason in exception_reasons(r["License"]):
            print(f"::warning title=License exception not allowed::{r['Name']}=={r['Version']}: {reason}")


main()
