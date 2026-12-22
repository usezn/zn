"""Edge cases for the license checks of CI: license-check-py.py and check-license-allowlist.py.

Each test runs the real script in a temp dir with fictitious data (example package names,
made-up license strings). Cases marked xfail(strict=True) are findings: the script accepts
input that the project has not decided to accept. When the decision is made and the script
changes, the xfail turns into a failure, so remove the marker then.
Run: python3 -m pytest -q .github/scripts/test_license_sbom_edges.py
"""
import json
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
PY_CHECK = HERE / "license-check-py.py"
ALLOW_CHECK = HERE / "check-license-allowlist.py"
ALLOWLIST_TEXT = "# SPDX ids accepted for shipped dependencies\nMIT\nBSD-3-Clause\nBSD-2-Clause\nApache-2.0\nISC\n"



def row(name, version, license_name):
    return {"Name": name, "Version": version, "License": license_name}


def run_py(tmp_path, rows, allow=ALLOWLIST_TEXT, raw=None):
    licenses = tmp_path / "licenses.json"
    licenses.write_text(raw if raw is not None else json.dumps(rows), encoding="utf-8")
    allow_file = tmp_path / "allowlist.txt"
    allow_file.write_text(allow, encoding="utf-8")
    return subprocess.run(
        [sys.executable, "-I", str(PY_CHECK), str(licenses), str(allow_file)],
        capture_output=True,
        text=True,
        check=False,
    )


def table_row(name, version, license_name, status):
    return f"| {name} | {version} | {license_name} | {status} |"


# --- license-check-py.py -----------------------------------------------------------------

@pytest.mark.parametrize(
    "expr, status",
    [
        ("(MIT OR GPL-3.0) AND GPL-2.0", "review"),  # OR group is fine, the AND part is denied
        ("(MIT OR GPL-3.0) AND (BSD-3-Clause OR GPL-2.0)", "ok"),
        ("Apache-2.0 OR GPL-2.0 WITH Classpath-exception-2.0", "ok"),  # the allowed alternative wins
        ("MIT OR", "review"),  # dangling operator
        ("MIT;", "review"),  # dangling separator
        ("   ", "review"),  # whitespace only
        ("", "review"),  # empty string
        ("Fictional-1.0", "review"),  # unknown id is flagged, not passed
        ("MIT WITH", "review"),
    ],
)
def test_dual_and_malformed_expressions(tmp_path, expr, status):
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", expr)])
    assert r.returncode == 0, r.stderr
    assert table_row("example-pkg", "1.0.0", expr, status) in r.stdout


def test_missing_license_field_fails_the_job_instead_of_passing(tmp_path):
    # Not a decision: the row has no "License" key, so the script raises KeyError and exits 1.
    # This is a fail-closed crash, not a policy, and it is pinned here so a change is noticed.
    r = run_py(tmp_path, [{"Name": "example-pkg", "Version": "1.0.0"}])
    assert r.returncode != 0
    assert "KeyError" in r.stderr


def test_null_license_fails_the_job_instead_of_passing(tmp_path):
    r = run_py(tmp_path, [{"Name": "example-pkg", "Version": "1.0.0", "License": None}])
    assert r.returncode != 0
    assert "Traceback" in r.stderr


def test_duplicate_rows_are_both_reported_and_counted(tmp_path):
    # Current behaviour: no de-duplication, so the header counts the row twice.
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "MIT"), row("example-pkg", "1.0.0", "MIT")])
    assert "### PyPI package and dependencies: 2 package(s), 0 outside the allowlist" in r.stdout


def test_llvm_exception_only_passes_on_apache(tmp_path):
    # deny.toml documents only "Apache-2.0 WITH LLVM-exception": the exception is not valid on MIT.
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "MIT WITH LLVM-exception")])
    assert table_row("example-pkg", "1.0.0", "MIT WITH LLVM-exception", "review") in r.stdout
    assert "exception LLVM-exception is only allowed with Apache-2.0" in r.stdout


def test_semicolon_between_licenses_means_or(tmp_path):
    # pip-licenses joins several licenses of one package with "; ". Any one of them being
    # allowed is enough: "MIT; GPL-3.0" passes, "GPL-3.0; GPL-2.0" does not.
    rows = [
        row("example-pkg", "1.0.0", "MIT; GPL-3.0"),
        row("example-pkg", "1.0.1", "GPL-3.0; MIT"),
        row("example-pkg", "1.0.2", "GPL-3.0; GPL-2.0"),
    ]
    r = run_py(tmp_path, rows)
    assert table_row("example-pkg", "1.0.0", "MIT; GPL-3.0", "ok") in r.stdout
    assert table_row("example-pkg", "1.0.1", "GPL-3.0; MIT", "ok") in r.stdout
    assert table_row("example-pkg", "1.0.2", "GPL-3.0; GPL-2.0", "review") in r.stdout


def test_unknown_spdx_id_that_looks_valid_is_flagged(tmp_path):
    # Even when the allowlist names the id, it is not an SPDX id, so the row is flagged.
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "MIT-Fictional-1.0")], allow=ALLOWLIST_TEXT + "MIT-Fictional-1.0\n")
    assert table_row("example-pkg", "1.0.0", "MIT-Fictional-1.0", "review") in r.stdout


def test_licenseref_id_on_the_allowlist_is_accepted(tmp_path):
    # LicenseRef-<idstring> is valid SPDX syntax without a list entry; the allowlist decides.
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "LicenseRef-Example-Internal")], allow=ALLOWLIST_TEXT + "LicenseRef-Example-Internal\n")
    assert table_row("example-pkg", "1.0.0", "LicenseRef-Example-Internal", "ok") in r.stdout


def test_licenseref_id_not_on_the_allowlist_is_flagged(tmp_path):
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "LicenseRef-Example-Internal")])
    assert table_row("example-pkg", "1.0.0", "LicenseRef-Example-Internal", "review") in r.stdout


def test_licence_that_changes_between_versions_is_judged_per_version(tmp_path):
    # The check judges each row on its own: an old permissive version does not cover a newer copyleft one.
    rows = [
        row("example-pkg", "1.0.0", "MIT"),
        row("example-pkg", "2.0.0", "GPL-3.0"),
    ]
    r = run_py(tmp_path, rows)
    assert r.returncode == 0, r.stderr
    assert table_row("example-pkg", "1.0.0", "MIT", "ok") in r.stdout
    assert table_row("example-pkg", "2.0.0", "GPL-3.0", "review") in r.stdout
    assert "### PyPI package and dependencies: 2 package(s), 1 outside the allowlist" in r.stdout


# The same license strings get the same verdict in license-check.mjs (see license-check.test.mjs).
# Only the cases on which both checks agree are listed here; the others are pinned separately.
SHARED_VERDICTS = [
    ("MIT", "ok"),
    ("BSD-3-Clause", "ok"),
    ("Apache-2.0", "ok"),
    ("GPL-3.0", "review"),
    ("MIT OR GPL-3.0", "ok"),
    ("GPL-3.0 OR MIT", "ok"),
    ("GPL-3.0 OR GPL-2.0", "review"),
    ("MIT AND BSD-3-Clause", "ok"),
    ("MIT AND GPL-3.0", "review"),
    ("(MIT OR GPL-3.0) AND BSD-3-Clause", "ok"),
    ("(MIT OR GPL-3.0) AND GPL-2.0", "review"),
    ("MIT OR (GPL-3.0 AND BSD-3-Clause)", "ok"),
    ("(MIT)", "ok"),
    ("Apache-2.0 WITH LLVM-exception", "ok"),
    ("Apache-2.0 WITH LLVM-exception OR MIT", "ok"),
    ("Apache-2.0 OR GPL-2.0 WITH Classpath-exception-2.0", "ok"),
    ("MIT WITH LLVM-exception", "review"),
    ("GPL-3.0 WITH LLVM-exception", "review"),
    ("Apache-2.0 WITH Classpath-exception-2.0", "review"),
    ("MIT WITH", "review"),
    ("Apache-2.0 WITH", "review"),
    ("MIT OR", "review"),
    ("MIT AND", "review"),
    ("(MIT", "review"),
    ("MIT)", "review"),
    ("MIT or GPL-3.0", "review"),
    ("Fictional-1.0", "review"),
    ("MIT-Fictional-1.0", "review"),
    ("UNLICENSED", "review"),
    ("NOASSERTION", "review"),
    ("UNKNOWN", "review"),
    ("GPL-2.0+", "review"),
    ("MIT+", "review"),
    ("CC0-1.0", "review"),
    ("MPL-2.0", "review"),
]


def test_shared_license_strings_get_the_verdicts_both_checks_agree_on(tmp_path):
    rows = [row(f"example-pkg-{i}", "1.0.0", expr) for i, (expr, _) in enumerate(SHARED_VERDICTS)]
    r = run_py(tmp_path, rows)
    assert r.returncode == 0, r.stderr
    for i, (expr, status) in enumerate(SHARED_VERDICTS):
        assert table_row(f"example-pkg-{i}", "1.0.0", expr, status) in r.stdout, expr


# Findings: the two checks disagree on these inputs (table run on both, see the PR text).
@pytest.mark.xfail(strict=True, reason="finding: a bare id is matched case-insensitively (the NAMES map), SPDX ids are case-sensitive")
def test_lower_case_spdx_id_is_not_a_match(tmp_path):
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "mit")])
    assert table_row("example-pkg", "1.0.0", "mit", "review") in r.stdout


def test_free_text_names_are_mapped_because_pip_licenses_prints_them(tmp_path):
    # pip-licenses prints classifier names; the npm check reads SPDX ids only, so this difference is by design.
    r = run_py(tmp_path, [row("example-pkg", "1.0.0", "MIT License")])
    assert table_row("example-pkg", "1.0.0", "MIT License", "ok") in r.stdout


# --- check-license-allowlist.py ----------------------------------------------------------

ALLOW = "# comment\nMIT\nZlib\n"
DENY = '[licenses]\nconfidence-threshold = 0.9\nallow = [\n    "MIT", # inline\n    "Zlib",\n]\n\n[bans]\nallow = ["x"]\n'
WORKFLOW = "      - uses: x\n        with:\n          allow-licenses: MIT, Zlib\n"


def run_allow(tmp_path, allow=ALLOW, deny=DENY, workflow=WORKFLOW):
    files = []
    for name, text in (("a.txt", allow), ("deny.toml", deny), ("w.yml", workflow)):
        p = tmp_path / name
        p.write_text(text, encoding="utf-8")
        files.append(str(p))
    return subprocess.run([sys.executable, "-I", str(ALLOW_CHECK), *files], capture_output=True, text=True, check=False)


def test_crlf_line_endings_in_the_lists_still_agree(tmp_path):
    r = run_allow(tmp_path, allow="MIT\r\nZlib\r\n", deny=DENY.replace("\n", "\r\n"), workflow=WORKFLOW.replace("\n", "\r\n"))
    assert r.returncode == 0, r.stdout + r.stderr


def test_lowercase_id_in_deny_is_a_difference_not_a_match(tmp_path):
    r = run_allow(tmp_path, deny=DENY.replace('"MIT"', '"mit"'))
    assert r.returncode == 1


def test_an_exception_on_a_base_outside_the_list_fails(tmp_path):
    deny = DENY.replace('"Zlib",', '"Zlib",\n    "GPL-3.0 WITH LLVM-exception",')
    r = run_allow(tmp_path, deny=deny)
    assert r.returncode == 1
    assert "GPL-3.0 WITH LLVM-exception" in r.stdout


def test_an_exception_expression_as_a_plain_entry_is_flagged(tmp_path):
    deny = DENY.replace('"Zlib",', '"Zlib",\n    "MIT OR Zlib",')
    r = run_allow(tmp_path, deny=deny)
    assert r.returncode == 1


def test_missing_allow_key_in_deny_fails_closed(tmp_path):
    r = run_allow(tmp_path, deny="[licenses]\nconfidence-threshold = 0.9\n")
    assert r.returncode == 2
    assert "allow" in r.stderr


def test_empty_workflow_value_fails_closed(tmp_path):
    r = run_allow(tmp_path, workflow="        with:\n          allow-licenses:\n")
    assert r.returncode == 2, "an empty allow-licenses value must not read as an agreeing empty list"


def test_an_empty_allowlist_with_real_entries_elsewhere_is_flagged(tmp_path):
    # Empty allowlist cannot agree with a non-empty deny.toml or workflow list.
    r = run_allow(tmp_path, allow="# nothing accepted\n")
    assert r.returncode == 1
    assert "deny.toml has MIT" in r.stdout


def test_an_invented_id_added_to_all_three_lists_is_rejected(tmp_path):
    allow = ALLOW + "Fictional-1.0\n"
    deny = DENY.replace('"Zlib",', '"Zlib",\n    "Fictional-1.0",')
    workflow = WORKFLOW.replace("MIT, Zlib", "MIT, Zlib, Fictional-1.0")
    r = run_allow(tmp_path, allow=allow, deny=deny, workflow=workflow)
    assert r.returncode == 1
    assert "a.txt:4: 'Fictional-1.0' is not an SPDX license id" in r.stdout
    assert "deny.toml:" in r.stdout and "'Fictional-1.0' is not an SPDX license id" in r.stdout
    assert "w.yml:" in r.stdout and "'Fictional-1.0' is not an SPDX license id" in r.stdout


def test_unknown_id_reports_the_file_line_and_id(tmp_path):
    r = run_allow(tmp_path, allow=ALLOW + "MIT-Fictional-1.0\n")
    assert r.returncode == 1
    assert "a.txt:4: 'MIT-Fictional-1.0' is not an SPDX license id (.github/spdx-ids.txt)" in r.stdout


def test_licenseref_id_in_all_three_lists_passes(tmp_path):
    allow = ALLOW + "LicenseRef-Example-Internal\n"
    deny = DENY.replace('"Zlib",', '"Zlib",\n    "LicenseRef-Example-Internal",')
    workflow = WORKFLOW.replace("MIT, Zlib", "MIT, Zlib, LicenseRef-Example-Internal")
    r = run_allow(tmp_path, allow=allow, deny=deny, workflow=workflow)
    assert r.returncode == 0, r.stdout + r.stderr


def test_unknown_exception_id_in_deny_is_reported_with_its_line(tmp_path):
    deny = DENY.replace('"Zlib",', '"Zlib",\n    "MIT WITH Fictional-exception",')
    r = run_allow(tmp_path, deny=deny)
    assert r.returncode == 1
    assert "deny.toml:6: 'Fictional-exception' is not an SPDX exception id" in r.stdout
