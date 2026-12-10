"""THIRD_PARTY_NOTICES.md lists exactly the runtime dependencies that pyproject.toml declares, ships in the
wheel and the sdist through license-files, and keeps the vendored gitleaks notice."""
import re
import sys
from pathlib import Path

if sys.version_info >= (3, 11):
    import tomllib
else:  # Python 3.10 has no tomllib; tomli is the same parser
    import tomli as tomllib

PKG = Path(__file__).resolve().parent.parent
NOTICES = PKG / "THIRD_PARTY_NOTICES.md"


def _name(requirement):
    return re.sub(r"[-_.]+", "-", re.split(r"[<>=!~;\[ ]", requirement.strip(), maxsplit=1)[0]).lower()


def _section(text, heading):
    m = re.search(r"^## " + re.escape(heading) + r"\n(.*?)(?=^## |\Z)", text, re.M | re.S)
    assert m, heading + " section is missing"
    return m.group(1)


def _rows(section):
    rows = []
    for line in section.splitlines():
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.split("|")[1:-1]]
        if len(cells) < 4 or cells[0] == "Package" or re.fullmatch(r"-+", cells[0]):
            continue
        rows.append(cells)
    return rows


def _project():
    with open(PKG / "pyproject.toml", "rb") as fh:
        return tomllib.load(fh)["project"]


def test_notices_list_exactly_the_declared_runtime_dependencies():
    declared = sorted(_name(d) for d in _project().get("dependencies", []))
    listed = sorted(_name(r[0]) for r in _rows(_section(NOTICES.read_text(encoding="utf-8"), "Runtime dependencies")))
    missing = [d for d in declared if d not in listed]
    extra = [d for d in listed if d not in declared]
    assert not missing, "declared but missing from THIRD_PARTY_NOTICES.md: " + ", ".join(missing)
    assert not extra, "listed in THIRD_PARTY_NOTICES.md but not declared: " + ", ".join(extra)


def test_notices_are_in_license_files():
    assert "THIRD_PARTY_NOTICES.md" in _project()["license-files"]
    assert NOTICES.is_file()


def test_vendored_gitleaks_notice_matches_the_rules_file():
    text = NOTICES.read_text(encoding="utf-8")
    assert "Copyright (c) 2019 Zachary Rice" in text
    rows = _rows(_section(text, "Vendored material"))
    assert any(r[0].startswith("gitleaks") and r[2] == "MIT" for r in rows)
    rules = (PKG / "src" / "zn_gate" / "rules.py").read_text(encoding="utf-8")
    version = re.search(r"gitleaks v(\d+\.\d+\.\d+)", rules).group(1)
    assert any(r[1] == version for r in rows), "gitleaks version in the notices differs from rules.py"
