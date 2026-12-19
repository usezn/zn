"""
Tests for signed per-agent, per-action evidence export (JSON and CSV) and offline verification.
Uses only temporary directories, synthetic ledger records, and ephemeral test keys.
"""

from __future__ import annotations

import csv
import io
import json
import os
import shutil
import stat
import subprocess
import sys

import pytest

import zn_gate
from zn_gate import evidence_actions as ea
from zn_gate.evidence import log_evidence


def _cli_env(home_dir):
    src = os.path.abspath(os.path.join(os.path.dirname(ea.__file__), ".."))
    return {**os.environ, "ZN_HOME": str(home_dir), "PYTHONPATH": src}


def _run_cli(home_dir, *cli_args):
    return subprocess.run(
        [sys.executable, "-m", "zn_gate", *cli_args],
        capture_output=True,
        text=True,
        env=_cli_env(home_dir),
        timeout=60,
    )


def _seed_ledger(ledger_path):
    records = [
        {
            "agent_environment": "claude-code",
            "tool_name": "Bash",
            "phase": "pre",
            "verdict": "block",
            "rule": "secret_read",
            "reason": "Blocked reading .env file",
            "payload": "cat .env",
        },
        {
            "agent_environment": "claude-code",
            "tool_name": "Read",
            "phase": "pre",
            "verdict": "allow",
            "rule": "",
            "reason": "",
            "payload": "README.md",
        },
        {
            "agent_environment": "cursor",
            "tool_name": "Bash",
            "phase": "pre",
            "verdict": "allow",
            "rule": "",
            "reason": "=CMD|'/C calc'!A0",
            "payload": "pytest -q",
        },
    ]
    for rec in records:
        assert log_evidence(rec, str(ledger_path)) is not None
    return str(ledger_path)


def _write_dated_chain(ledger_path, items):
    """Write a valid SHA-256 hash-chained ledger with explicit UTC timestamps."""
    import hashlib
    from zn_gate.evidence import GENESIS_HASH, _canonical_forms

    prev = GENESIS_HASH
    lines = []
    for idx, item in enumerate(items):
        base = {
            "id": f"ev-{idx}",
            "timestamp": item["timestamp"],
            "agent_environment": item.get("agent_environment", "claude-code"),
            "tool_name": item.get("tool_name", "Bash"),
            "phase": "pre",
            "verdict": item.get("verdict", "allow"),
            "rule": item.get("rule", ""),
            "reason": item.get("reason", ""),
            "prev_hash": prev,
        }
        canon = _canonical_forms(base)[0]
        rec_hash = hashlib.sha256(f"{prev}:{canon}".encode("utf-8")).hexdigest()
        rec = {**base, "record_hash": rec_hash}
        lines.append(json.dumps(rec))
        prev = rec_hash
    ledger_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(ledger_path)


# ------------------------------------------------------------------- unit tests

def test_lazy_public_exports():
    assert callable(zn_gate.export_agent_actions)
    assert callable(zn_gate.sign_export_bytes)
    assert callable(zn_gate.verify_export_signature)


def test_json_export_per_agent_per_action_summary_and_no_preview(tmp_path):
    ledger = _seed_ledger(tmp_path / "evidence.jsonl")
    res = ea.export_agent_actions(ledger, format="json")
    assert res["valid"] is True
    assert res["total"] == 3
    assert res["ledger_total"] == 3
    doc = json.loads(res["content"])
    assert doc["schema_version"] == "1.0"
    assert doc["export_format"] == "agent-actions-json"
    assert doc["ledger"]["chain_verified"] is True
    assert doc["ledger"]["exported_records"] == 3
    assert list(doc["by_agent"].keys()) == ["claude-code", "cursor"]
    assert doc["by_agent"]["claude-code"]["total"] == 2
    assert doc["by_agent"]["claude-code"]["blocked"] == 1
    assert doc["by_agent"]["claude-code"]["allowed"] == 1
    assert doc["by_agent"]["claude-code"]["actions"]["Bash"]["blocked"] == 1
    assert doc["by_agent"]["claude-code"]["actions"]["Read"]["allowed"] == 1
    assert doc["by_agent"]["cursor"]["actions"]["Bash"]["allowed"] == 1
    assert all("payload_preview" not in row for row in doc["actions"])


def test_json_export_include_preview(tmp_path):
    ledger = _seed_ledger(tmp_path / "evidence.jsonl")
    res = ea.export_agent_actions(ledger, format="json", include_preview=True)
    doc = json.loads(res["content"])
    assert doc["actions"][0]["payload_preview"] == "cat .env"


def test_csv_export_headers_and_formula_injection_protection(tmp_path):
    ledger = _seed_ledger(tmp_path / "evidence.jsonl")
    res = ea.export_agent_actions(ledger, format="csv")
    assert res["valid"] is True
    assert "\r\n" not in res["content"]
    rows = list(csv.DictReader(io.StringIO(res["content"])))
    assert len(rows) == 3
    assert list(rows[0].keys()) == ea.ACTION_CSV_HEADERS
    # Free-form reason is omitted by default (only included with include_preview=True).
    assert "reason" not in rows[0]
    res_prev = ea.export_agent_actions(ledger, format="csv", include_preview=True)
    prev_rows = list(csv.DictReader(io.StringIO(res_prev["content"])))
    assert prev_rows[2]["reason"].startswith("'=CMD")
    assert rows[0]["agent"] == "claude-code"
    assert rows[0]["action"] == "Bash"
    assert rows[0]["outcome"] == "blocked"


def test_filters_agent_action_and_date_range(tmp_path):
    ledger = _write_dated_chain(
        tmp_path / "evidence.jsonl",
        [
            {"timestamp": "2026-12-01T10:00:00Z", "agent_environment": "claude-code", "tool_name": "Bash", "verdict": "block"},
            {"timestamp": "2026-12-02T12:00:00Z", "agent_environment": "claude-code", "tool_name": "Read", "verdict": "allow"},
            {"timestamp": "2026-12-03T15:30:00Z", "agent_environment": "cursor", "tool_name": "Bash", "verdict": "allow"},
        ],
    )
    by_agent = ea.export_agent_actions(ledger, format="json", agent="claude-code")
    assert by_agent["total"] == 2
    by_action = ea.export_agent_actions(ledger, format="json", action="Bash")
    assert by_action["total"] == 2
    by_date = ea.export_agent_actions(ledger, format="json", since="2026-12-02", until="2026-12-02")
    assert by_date["total"] == 1
    assert by_date["valid"] is True
    doc = json.loads(by_date["content"])
    assert doc["actions"][0]["action"] == "Read"

    with pytest.raises(ea.ExportOptionError):
        ea.export_agent_actions(ledger, format="json", since="2026-12-05", until="2026-12-01")


def test_hmac_sign_and_verify_json_and_csv(tmp_path):
    ledger = _seed_ledger(tmp_path / "evidence.jsonl")
    key_path = tmp_path / "signing.key"
    key_path.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    key_path.chmod(0o600)

    for fmt in ("json", "csv"):
        res = ea.export_agent_actions(ledger, format=fmt)
        out_file = tmp_path / f"actions.{fmt}"
        sig_file = tmp_path / f"actions.{fmt}.sig.json"
        raw = res["content"].encode("utf-8")
        out_file.write_bytes(raw)
        env = ea.sign_export_bytes(res, raw, alg="hmac-sha256", key_path=str(key_path))
        sig_file.write_text(ea.signature_envelope_text(env), encoding="utf-8")

        ver = ea.verify_export_signature(str(out_file), str(sig_file), key_path=str(key_path))
        assert ver["valid"] is True
        assert ver["signature_valid"] is True
        assert ver["hash_valid"] is True
        assert ver["chain_verified"] is True
        assert ver["alg"] == "HMAC-SHA256"
        assert ver["records"] == 3


def test_verify_detects_modified_export_and_modified_statement_and_wrong_key(tmp_path):
    ledger = _seed_ledger(tmp_path / "evidence.jsonl")
    key1 = tmp_path / "k1.key"
    key2 = tmp_path / "k2.key"
    key1.write_text("a" * 64 + "\n", encoding="utf-8")
    key2.write_text("b" * 64 + "\n", encoding="utf-8")
    key1.chmod(0o600)
    key2.chmod(0o600)

    res = ea.export_agent_actions(ledger, format="json")
    out_file = tmp_path / "actions.json"
    sig_file = tmp_path / "actions.json.sig.json"
    raw = res["content"].encode("utf-8")
    out_file.write_bytes(raw)
    env = ea.sign_export_bytes(res, raw, alg="hmac-sha256", key_path=str(key1))
    sig_file.write_text(ea.signature_envelope_text(env), encoding="utf-8")

    # Wrong key
    ver_wrong = ea.verify_export_signature(str(out_file), str(sig_file), key_path=str(key2))
    assert ver_wrong["valid"] is False
    assert ver_wrong["signature_valid"] is False

    # Modified statement in .sig.json
    tampered_env = json.loads(sig_file.read_text(encoding="utf-8"))
    tampered_env["statement"]["records"] = 999
    tampered_sig = tmp_path / "tampered.sig.json"
    tampered_sig.write_text(json.dumps(tampered_env), encoding="utf-8")
    ver_stmt = ea.verify_export_signature(str(out_file), str(tampered_sig), key_path=str(key1))
    assert ver_stmt["valid"] is False
    assert ver_stmt["signature_valid"] is False

    # Modified export file after signing
    out_file.write_bytes(raw + b" ")
    ver_mod = ea.verify_export_signature(str(out_file), str(sig_file), key_path=str(key1))
    assert ver_mod["valid"] is False
    assert ver_mod["signature_valid"] is True
    assert ver_mod["hash_valid"] is False


def test_short_hmac_key_rejected(tmp_path):
    short_key = tmp_path / "short.key"
    short_key.write_text("too-short", encoding="utf-8")
    short_key.chmod(0o600)
    with pytest.raises(ea.ExportSignError):
        ea.load_or_create_hmac_key(str(short_key), create=False)


def test_tampered_ledger_fails_closed_on_export_and_verify(tmp_path):
    ledger_path = tmp_path / "evidence.jsonl"
    _seed_ledger(ledger_path)
    # Tamper first record's verdict in the ledger file.
    lines = ledger_path.read_text(encoding="utf-8").splitlines()
    rec0 = json.loads(lines[0])
    rec0["verdict"] = "allow"
    lines[0] = json.dumps(rec0)
    ledger_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    out_file = tmp_path / "tampered.json"
    proc = _run_cli(tmp_path, "evidence", "actions", "--format", "json", "--output", str(out_file), "--sign")
    assert proc.returncode == 1
    assert "Tamper detected" in proc.stderr
    assert out_file.exists()
    sig_file = tmp_path / "tampered.json.sig.json"
    assert sig_file.exists()

    # Verification must fail closed because chain_verified is False.
    ver = _run_cli(tmp_path, "evidence", "actions", "--verify-export", str(out_file))
    assert ver.returncode == 1
    assert "ledger chain did not verify" in ver.stderr


# ------------------------------------------------------------------- CLI tests

def test_cli_signed_round_trip_and_auto_key_permissions(tmp_path):
    _seed_ledger(tmp_path / "evidence.jsonl")
    out_csv = tmp_path / "compliance.csv"

    exp = _run_cli(
        tmp_path, "evidence", "actions",
        "--format", "csv",
        "--agent", "claude-code",
        "--output", str(out_csv),
        "--sign",
    )
    assert exp.returncode == 0, exp.stderr
    assert "Signed: HMAC-SHA256" in exp.stdout
    assert out_csv.exists()
    sig_file = tmp_path / "compliance.csv.sig.json"
    assert sig_file.exists()
    key_file = tmp_path / ea.DEFAULT_SIGNING_KEY_FILE
    assert key_file.exists()
    if os.name == "posix":
        assert stat.S_IMODE(os.stat(key_file).st_mode) == 0o600
        assert stat.S_IMODE(os.stat(sig_file).st_mode) == 0o600

    ver = _run_cli(tmp_path, "evidence", "actions", "--verify-export", str(out_csv))
    assert ver.returncode == 0, ver.stderr
    assert "Export signature VALID" in ver.stdout
    assert "2 records" in ver.stdout


def test_cli_refuses_sign_without_output_and_existing_sig_and_bad_combos(tmp_path):
    _seed_ledger(tmp_path / "evidence.jsonl")

    # --sign without --output -> exit 2
    r1 = _run_cli(tmp_path, "evidence", "actions", "--sign")
    assert r1.returncode == 2
    assert "--sign needs --output" in r1.stderr

    # Existing .sig.json -> exit 2, never overwritten
    out = tmp_path / "dup.json"
    sig = tmp_path / "dup.json.sig.json"
    sig.write_text("keep-me", encoding="utf-8")
    r2 = _run_cli(tmp_path, "evidence", "actions", "--output", str(out), "--sign")
    assert r2.returncode == 2
    assert sig.read_text(encoding="utf-8") == "keep-me"
    assert not out.exists()

    # --output pointing to ledger itself -> exit 2
    r3 = _run_cli(tmp_path, "evidence", "actions", "--output", str(tmp_path / "evidence.jsonl"))
    assert r3.returncode == 2

    # --verify-export without actions -> exit 2
    r4 = _run_cli(tmp_path, "evidence", "--verify-export", str(out))
    assert r4.returncode == 2

    # --export --format json -> exit 2 (json is for evidence actions, not raw --export)
    r5 = _run_cli(tmp_path, "evidence", "--export", "--format", "json")
    assert r5.returncode == 2


@pytest.mark.skipif(os.name != "posix", reason="POSIX symlink check")
def test_cli_refuses_symlink_output_and_verify_target(tmp_path):
    _seed_ledger(tmp_path / "evidence.jsonl")
    real_target = tmp_path / "real.json"
    real_target.write_text("original", encoding="utf-8")
    link = tmp_path / "link.json"
    os.symlink(real_target, link)

    r1 = _run_cli(tmp_path, "evidence", "actions", "--output", str(link))
    assert r1.returncode == 2
    assert real_target.read_text(encoding="utf-8") == "original"

    ver = ea.verify_export_signature(str(link), str(tmp_path / "missing.sig.json"))
    assert ver["valid"] is False
    assert "symbolic link" in ver["error"]


def _have_cryptography():
    try:
        import cryptography  # noqa: F401
        return True
    except ImportError:
        return False


def _no_ed25519_backend():
    # Key files are made with `cryptography` when it is installed; otherwise the openssl command
    # makes them and the signer needs an openssl that no ordinary account can change.
    if _have_cryptography():
        return False
    return shutil.which("openssl") is None or ea._find_openssl() is None


def _make_ed25519_pair(priv_pem, pub_pem):
    if _have_cryptography():
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives.serialization import (
            Encoding, NoEncryption, PrivateFormat, PublicFormat,
        )

        key = Ed25519PrivateKey.generate()
        priv_pem.write_bytes(key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()))
        pub_pem.write_bytes(key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo))
        return
    subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", str(priv_pem)], check=True)
    subprocess.run(["openssl", "pkey", "-in", str(priv_pem), "-pubout", "-out", str(pub_pem)], check=True)


@pytest.mark.skipif(_no_ed25519_backend(), reason="no trusted openssl or cryptography package")
def test_ed25519_sign_and_verify_with_openssl(tmp_path):
    _seed_ledger(tmp_path / "evidence.jsonl")
    priv_pem = tmp_path / "ed25519.priv.pem"
    pub_pem = tmp_path / "ed25519.pub.pem"
    _make_ed25519_pair(priv_pem, pub_pem)
    priv_pem.chmod(0o600)

    out_json = tmp_path / "signed_ed25519.json"
    exp = _run_cli(
        tmp_path, "evidence", "actions",
        "--format", "json",
        "--output", str(out_json),
        "--sign",
        "--sign-alg", "ed25519",
        "--sign-key", str(priv_pem),
    )
    assert exp.returncode == 0, exp.stderr
    assert "Signed: Ed25519" in exp.stdout

    # Verify offline using only the public key PEM.
    ver_ok = _run_cli(
        tmp_path, "evidence", "actions",
        "--verify-export", str(out_json),
        "--sign-key", str(pub_pem),
    )
    assert ver_ok.returncode == 0, ver_ok.stderr
    assert "Export signature VALID (Ed25519" in ver_ok.stdout

    # Verification without --sign-key must fail closed.
    ver_nokey = _run_cli(tmp_path, "evidence", "actions", "--verify-export", str(out_json))
    assert ver_nokey.returncode == 1

    # Tampered file must fail verification.
    out_json.write_bytes(out_json.read_bytes() + b"\n")
    ver_bad = _run_cli(
        tmp_path, "evidence", "actions",
        "--verify-export", str(out_json),
        "--sign-key", str(pub_pem),
    )
    assert ver_bad.returncode == 1


def test_default_export_omits_free_form_reason_with_secret_or_prompt(tmp_path):
    from zn_gate import evidence
    from zn_gate.evidence_actions import export_agent_actions

    secret_marker = "sk-live-fake-secret-value-99999"
    ledger = str(tmp_path / "evidence.jsonl")
    evidence.log_evidence(
        {
            "agent_environment": "claude-code",
            "tool_name": "Read",
            "verdict": "block",
            "rule": "dotenv_read",
            "reason": f"Matched prompt containing {secret_marker}",
            "payload": secret_marker,
        },
        file_path=ledger,
    )
    res_json = export_agent_actions(ledger, format="json")
    assert secret_marker not in res_json["content"]
    doc = json.loads(res_json["content"])
    assert "reason" not in doc["actions"][0]
    res_csv = export_agent_actions(ledger, format="csv")
    assert secret_marker not in res_csv["content"]


def test_csv_formula_guard_neutralizes_leading_whitespace():
    from zn_gate.evidence_timesketch import csv_cell

    for payload in (" =CMD|'calc'!A0", "   +1+1", " -2+3", "  @SUM(A1)", "\t=1+1", " \n=HYPERLINK()"):
        cell = csv_cell(payload)
        assert cell.startswith(chr(34) + chr(39)), f"expected leading apostrophe for {payload!r}, got {cell!r}"


def test_export_respects_max_rows_bound_on_large_ledger(tmp_path):
    from zn_gate import evidence
    from zn_gate.evidence_actions import export_agent_actions

    ledger = str(tmp_path / "evidence.jsonl")
    for _ in range(120):
        evidence.log_evidence(
            {
                "agent_environment": "example-agent",
                "tool_name": "Bash",
                "verdict": "allow",
                "payload": "ls",
            },
            file_path=ledger,
        )
    res = export_agent_actions(ledger, format="json", max_rows=25)
    assert res["total"] == 25
    assert res["matched_records"] == 120
    assert res["truncated"] is True
    doc = json.loads(res["content"])
    assert len(doc["actions"]) == 25
    assert doc["ledger"]["truncated"] is True
    assert doc["ledger"]["matched_records"] == 120
    assert doc["by_agent"]["example-agent"]["total"] == 120


def _seed_many(tmp_path, n):
    from zn_gate import evidence

    ledger = str(tmp_path / "evidence.jsonl")
    for _ in range(n):
        evidence.log_evidence(
            {"agent_environment": "example-agent", "tool_name": "Bash", "verdict": "allow", "payload": "ls"},
            file_path=ledger,
        )
    return ledger


@pytest.mark.parametrize("fmt", ["json", "csv"])
def test_truncated_export_is_marked_signed_and_reported_on_verify(tmp_path, fmt):
    ledger = _seed_many(tmp_path, 12)
    key_path = tmp_path / "signing.key"
    key_path.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    key_path.chmod(0o600)
    res = ea.export_agent_actions(ledger, format=fmt, max_rows=5)
    assert res["truncated"] is True
    if fmt == "csv":
        last = list(csv.reader(io.StringIO(res["content"])))[-1]
        assert last[0].startswith("TRUNCATED:")
        assert "5 of 12" in last[0]
    else:
        doc = json.loads(res["content"])
        assert doc["ledger"]["truncation_notice"].startswith("TRUNCATED:")
    raw = res["content"].encode("utf-8")
    env = ea.sign_export_bytes(res, raw, alg="hmac-sha256", key_path=str(key_path))
    st = env["statement"]
    assert st["truncated"] is True and st["matched_records"] == 12 and st["records"] == 5
    out_file = tmp_path / f"a.{fmt}"
    out_file.write_bytes(raw)
    sig_file = tmp_path / f"a.{fmt}.sig.json"
    sig_file.write_text(ea.signature_envelope_text(env), encoding="utf-8")
    ver = ea.verify_export_signature(str(out_file), str(sig_file), key_path=str(key_path))
    assert ver["valid"] is True
    assert ver["truncated"] is True
    assert ver["matched_records"] == 12


def test_complete_export_has_no_truncation_marker(tmp_path):
    ledger = _seed_many(tmp_path, 3)
    res = ea.export_agent_actions(ledger, format="csv", max_rows=10)
    assert res["truncated"] is False
    assert "TRUNCATED" not in res["content"]


def test_statement_without_truncated_flag_fails_verification(tmp_path):
    ledger = _seed_many(tmp_path, 2)
    key_path = tmp_path / "signing.key"
    key_path.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    key_path.chmod(0o600)
    res = ea.export_agent_actions(ledger, format="json")
    raw = res["content"].encode("utf-8")
    statement = ea.build_export_statement(res, raw)
    del statement["truncated"]
    key = ea.load_or_create_hmac_key(str(key_path), create=False)
    import hashlib
    import hmac as _hmac

    sig = _hmac.new(key, ea._canonical_json(statement), hashlib.sha256).hexdigest()
    env = {"statement": statement, "signature": {"alg": "HMAC-SHA256", "kid": ea.hmac_kid(key), "sig": sig}}
    out_file = tmp_path / "a.json"
    out_file.write_bytes(raw)
    sig_file = tmp_path / "a.json.sig.json"
    sig_file.write_text(json.dumps(env), encoding="utf-8")
    ver = ea.verify_export_signature(str(out_file), str(sig_file), key_path=str(key_path))
    assert ver["valid"] is False
    assert "complete" in ver["error"]


def test_cli_truncated_export_warns_and_exits_3_and_max_rows_raises_cap(tmp_path):
    _seed_many(tmp_path, 8)
    out = tmp_path / "t.csv"
    cut = _run_cli(tmp_path, "evidence", "actions", "--format", "csv", "--max-rows", "3", "--output", str(out), "--sign")
    assert cut.returncode == 3, cut.stderr
    assert "INCOMPLETE" in cut.stderr and "3 of 8" in cut.stderr
    assert out.exists() and (tmp_path / "t.csv.sig.json").exists()
    ver = _run_cli(tmp_path, "evidence", "actions", "--verify-export", str(out))
    assert ver.returncode == 3
    assert "INCOMPLETE" in ver.stderr

    out2 = tmp_path / "full.csv"
    full = _run_cli(tmp_path, "evidence", "actions", "--format", "csv", "--max-rows", "8", "--output", str(out2), "--sign")
    assert full.returncode == 0, full.stderr
    ver2 = _run_cli(tmp_path, "evidence", "actions", "--verify-export", str(out2))
    assert ver2.returncode == 0, ver2.stderr


def test_cli_max_rows_validation(tmp_path):
    _seed_many(tmp_path, 1)
    for bad in ("0", "-2", "abc"):
        r = _run_cli(tmp_path, "evidence", "actions", "--max-rows", bad)
        assert r.returncode == 2, (bad, r.stderr)
    r = _run_cli(tmp_path, "evidence", "--export", "--max-rows", "5")
    assert r.returncode == 2
    assert "--max-rows works only with evidence actions" in r.stderr


def test_openssl_lookup_skips_a_planted_path_binary(tmp_path, monkeypatch):
    if os.name != "posix":
        pytest.skip("POSIX permission model")
    plant = tmp_path / "bin"
    plant.mkdir()
    fake = plant / "openssl"
    fake.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(plant))
    assert ea._find_openssl() != str(fake)
    # A user-owned binary is never trusted, even when it is the only one on PATH.
    from zn_gate import evidence_trust as trust

    assert trust.is_trusted_openssl_binary(str(fake)) is False


def test_openssl_trust_refuses_batch_wrappers_and_relative_paths_on_windows():
    from zn_gate import evidence_trust as trust

    trust._set_windows_acl_test_hooks(platform="nt")
    try:
        assert trust.is_trusted_openssl_binary(r"\\fixture-host\tools\openssl.cmd") is False
        assert trust.is_trusted_openssl_binary(r"\\fixture-host\tools\openssl.bat") is False
        assert trust.is_trusted_openssl_binary("openssl.exe") is False
    finally:
        trust._reset_windows_acl_test_hooks()


OWNER_SID = "S-1-5-21-111-222-333-1001"
OWNER_ONLY = "O:" + OWNER_SID + "G:SYD:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;" + OWNER_SID + ")"
SHARED = OWNER_ONLY + "(A;;FR;;;BU)"


def _win_hooks(trust, sddl_for):
    trust._set_windows_acl_test_hooks(
        platform="nt",
        user_sid=lambda: OWNER_SID,
        read_sddl=sddl_for,
        set_dir_acl=lambda d, sid: None,
    )


def test_windows_existing_hmac_key_with_shared_acl_is_refused(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    _win_hooks(trust, lambda p: SHARED if p == str(key) else OWNER_ONLY)
    try:
        with pytest.raises(ea.ExportSignError, match="Windows ACL"):
            ea.load_or_create_hmac_key(str(key), create=False)
    finally:
        trust._reset_windows_acl_test_hooks()


def test_windows_hmac_key_in_shared_folder_is_refused_and_owner_only_key_is_used(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    _win_hooks(trust, lambda p: SHARED if p == str(tmp_path) else OWNER_ONLY)
    try:
        with pytest.raises(ea.ExportSignError, match="Windows ACL"):
            ea.load_or_create_hmac_key(str(key), create=False)
        _win_hooks(trust, lambda p: OWNER_ONLY)
        assert len(ea.load_or_create_hmac_key(str(key), create=False)) == 32
    finally:
        trust._reset_windows_acl_test_hooks()


def test_windows_new_hmac_key_checks_acl_and_is_removed_when_unsafe(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "newdir" / "k.key"
    calls = []
    trust._set_windows_acl_test_hooks(
        platform="nt",
        user_sid=lambda: OWNER_SID,
        read_sddl=lambda p: OWNER_ONLY,
        set_dir_acl=lambda d, sid: calls.append(d),
    )
    try:
        ea.load_or_create_hmac_key(str(key))
        assert calls == [str(tmp_path / "newdir")]
        assert key.exists()
        key.unlink()
        _win_hooks(trust, lambda p: SHARED if p == str(key) else OWNER_ONLY)
        with pytest.raises(ea.ExportSignError):
            ea.load_or_create_hmac_key(str(key))
        assert not key.exists()
    finally:
        trust._reset_windows_acl_test_hooks()


def test_signed_csv_cli_round_trip_records_completeness_in_the_statement(tmp_path):
    _seed_many(tmp_path, 4)
    out = tmp_path / "c.csv"
    r = _run_cli(tmp_path, "evidence", "actions", "--format", "csv", "--output", str(out), "--sign")
    assert r.returncode == 0, r.stderr
    st = json.loads((tmp_path / "c.csv.sig.json").read_text(encoding="utf-8"))["statement"]
    assert st["truncated"] is False and st["matched_records"] == 4 and st["records"] == 4


def test_windows_owner_rights_and_creator_owner_entries_are_accepted():
    from zn_gate import evidence_trust as trust

    sddl = "D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;OW)(A;;FA;;;CO)(A;;FA;;;" + OWNER_SID + ")"
    assert trust.sddl_owner_only_violation(sddl, OWNER_SID) is None
    assert trust.sddl_owner_only_violation(sddl + "(A;;FR;;;WD)", OWNER_SID) == "WD"


def test_windows_existing_shared_parent_is_refused_before_a_key_is_created(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "k.key"
    _win_hooks(trust, lambda p: SHARED if p == str(tmp_path) else OWNER_ONLY)
    try:
        with pytest.raises(ea.ExportSignError, match="Windows ACL"):
            ea.load_or_create_hmac_key(str(key))
        assert not key.exists()
    finally:
        trust._reset_windows_acl_test_hooks()


def test_windows_key_made_by_a_racing_process_is_acl_checked_before_it_is_read(tmp_path, monkeypatch):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "k.key"
    real_lexists = os.path.lexists
    state = {"first": True}

    def lexists(p):
        if str(p) == str(key) and state["first"]:
            state["first"] = False
            key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")  # appears after the first look
            return False
        return real_lexists(p)

    monkeypatch.setattr(ea.os.path, "lexists", lexists)
    _win_hooks(trust, lambda p: SHARED if p == str(key) else OWNER_ONLY)
    try:
        with pytest.raises(ea.ExportSignError, match="Windows ACL"):
            ea.load_or_create_hmac_key(str(key))
    finally:
        trust._reset_windows_acl_test_hooks()


def test_truncated_export_timestamps_describe_the_exported_rows(tmp_path):
    ledger = _write_dated_chain(
        tmp_path / "evidence.jsonl",
        [{"timestamp": f"2026-10-0{n}T10:00:00Z"} for n in range(1, 7)],
    )
    full = ea.export_agent_actions(ledger, format="json")
    rows = json.loads(full["content"])["actions"]
    cut = ea.export_agent_actions(ledger, format="json", max_rows=2)
    assert cut["truncated"] is True
    doc = json.loads(cut["content"])["ledger"]
    ts = [r["timestamp"] for r in rows]
    assert doc["first_timestamp"] == ts[0] and doc["last_timestamp"] == ts[1]
    assert doc["matched_first_timestamp"] == ts[0] and doc["matched_last_timestamp"] == ts[-1]
    assert cut["last_timestamp"] == ts[1] and cut["matched_last_timestamp"] == ts[-1]
    st = ea.build_export_statement(cut, cut["content"].encode("utf-8"))
    assert st["last_timestamp"] == ts[1] and st["matched_last_timestamp"] == ts[-1]
    assert full["last_timestamp"] == full["matched_last_timestamp"] == ts[-1]


def _posix_key(tmp_path, mode=0o600):
    key = tmp_path / "keys" / "k.key"
    key.parent.mkdir(mode=0o700)
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    key.chmod(mode)
    return key


@pytest.mark.skipif(os.name != "posix", reason="POSIX permission model")
def test_posix_good_key_works_and_permissive_keys_are_refused_not_changed(tmp_path):
    key = _posix_key(tmp_path)
    assert len(ea.load_or_create_hmac_key(str(key), create=False)) == 32
    for mode in (0o644, 0o640, 0o604, 0o660):
        key.chmod(mode)
        with pytest.raises(ea.ExportSignError, match="chmod 600"):
            ea.load_or_create_hmac_key(str(key), create=False)
        with pytest.raises(ea.ExportSignError, match="chmod 600"):
            ea.load_or_create_hmac_key(str(key))
        assert stat.S_IMODE(key.stat().st_mode) == mode


@pytest.mark.skipif(os.name != "posix", reason="POSIX permission model")
def test_posix_key_owned_by_another_user_symlink_and_open_folder_are_refused(tmp_path, monkeypatch):
    key = _posix_key(tmp_path)
    real_euid = os.geteuid()
    monkeypatch.setattr(ea.os, "geteuid", lambda: real_euid + 1)
    with pytest.raises(ea.ExportSignError, match="not owned"):
        ea.load_or_create_hmac_key(str(key), create=False)
    monkeypatch.undo()

    link = tmp_path / "keys" / "link.key"
    link.symlink_to(key)
    with pytest.raises(ea.ExportSignError, match="symbolic link"):
        ea.load_or_create_hmac_key(str(link), create=False)

    key.parent.chmod(0o777)
    with pytest.raises(ea.ExportSignError, match="chmod go-w"):
        ea.load_or_create_hmac_key(str(key), create=False)
    key.parent.chmod(0o755)  # readable by others but not writable: the key itself is private
    assert len(ea.load_or_create_hmac_key(str(key), create=False)) == 32


@pytest.mark.parametrize("flags", [
    ["--sign"],
    ["--sign-alg", "ed25519"],
    ["--sign-key", "k.key"],
    ["--signature", "x.sig.json"],
    ["--agent", "cursor"],
    ["--action", "Bash"],
])
def test_actions_only_flags_are_refused_outside_evidence_actions(tmp_path, flags):
    _seed_many(tmp_path, 2)
    for base in (["evidence", "--export", "--output", str(tmp_path / "f.jsonl")], ["evidence", "pack", "--out", str(tmp_path / "p")]):
        r = _run_cli(tmp_path, *base, *flags)
        assert r.returncode == 2, (base, flags, r.stderr)
        assert f"{flags[0]} works only with evidence actions" in r.stderr
    assert not (tmp_path / "f.jsonl").exists() and not (tmp_path / "p").exists()


def test_plain_export_without_actions_flags_still_works(tmp_path):
    _seed_many(tmp_path, 2)
    r = _run_cli(tmp_path, "evidence", "--export", "--output", str(tmp_path / "f.jsonl"))
    assert r.returncode == 0, r.stderr


# --------------------------------------------------------------------------- review fixes

def _unreadable_ledger(monkeypatch):
    def _boom(path):
        raise ea.EvidenceLedgerError("cannot read the log")
    monkeypatch.setattr(ea, "ledger_snapshot", _boom)


@pytest.mark.parametrize("bad", [0, -1])
def test_max_rows_is_validated_before_the_ledger_is_read(tmp_path, monkeypatch, bad):
    _unreadable_ledger(monkeypatch)
    with pytest.raises(ValueError, match="max_rows"):
        ea.export_agent_actions(str(tmp_path / "evidence.jsonl"), max_rows=bad)


def test_read_error_result_carries_the_documented_keys_and_is_not_signable(tmp_path, monkeypatch):
    _unreadable_ledger(monkeypatch)
    res = ea.export_agent_actions(str(tmp_path / "evidence.jsonl"), max_rows=7)
    assert res["read_error"] is True
    assert res["matched_records"] == 0
    assert res["truncated"] is False
    assert res["max_rows"] == 7
    with pytest.raises(ValueError, match="could not be read"):
        ea.build_export_statement(res, b"")
    with pytest.raises(ValueError, match="could not be read"):
        ea.sign_export_bytes(res, b"", alg="hmac-sha256", key_path=str(tmp_path / "k.key"))
    assert not (tmp_path / "k.key").exists()


def _ed_priv_key(tmp_path, mode=0o600):
    key = tmp_path / "keys" / "ed.priv.pem"
    key.parent.mkdir(mode=0o700)
    _make_ed25519_pair(key, tmp_path / "keys" / "ed.pub.pem")
    key.chmod(mode)
    return key


@pytest.mark.skipif(os.name != "posix", reason="POSIX permission model")
@pytest.mark.skipif(_no_ed25519_backend(), reason="no trusted openssl or cryptography package")
def test_ed25519_private_key_must_be_private_like_the_hmac_key(tmp_path, monkeypatch):
    key = _ed_priv_key(tmp_path)
    kid, sig = ea._ed25519_sign(b"message", str(key))
    assert kid and sig
    for mode in (0o644, 0o640, 0o604):
        key.chmod(mode)
        with pytest.raises(ea.ExportSignError, match="chmod 600"):
            ea._ed25519_sign(b"message", str(key))
        assert stat.S_IMODE(key.stat().st_mode) == mode
    key.chmod(0o600)

    real_euid = os.geteuid()
    monkeypatch.setattr(ea.os, "geteuid", lambda: real_euid + 1)
    with pytest.raises(ea.ExportSignError, match="not owned"):
        ea._ed25519_sign(b"message", str(key))
    monkeypatch.undo()

    link = tmp_path / "keys" / "link.pem"
    link.symlink_to(key)
    with pytest.raises(ea.ExportSignError, match="symbolic link"):
        ea._ed25519_sign(b"message", str(link))


@pytest.mark.skipif(os.name != "posix", reason="POSIX permission model")
def test_sign_export_bytes_refuses_a_shared_ed25519_key(tmp_path):
    ledger = tmp_path / "evidence.jsonl"
    _seed_ledger(ledger)
    res = ea.export_agent_actions(str(ledger), format="json")
    key = tmp_path / "keys" / "ed.priv.pem"
    key.parent.mkdir(mode=0o700)
    key.write_text("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")
    key.chmod(0o644)
    with pytest.raises(ea.ExportSignError, match="chmod 600"):
        ea.sign_export_bytes(res, res["content"].encode("utf-8"), alg="ed25519", key_path=str(key))


@pytest.mark.skipif(os.name != "posix", reason="POSIX permission model")
def test_ed25519_key_in_a_folder_others_can_change_is_refused(tmp_path):
    key = tmp_path / "keys" / "ed.priv.pem"
    key.parent.mkdir(mode=0o700)
    key.write_text("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")
    key.chmod(0o600)
    key.parent.chmod(0o777)
    with pytest.raises(ea.ExportSignError, match="chmod go-w"):
        ea._ed25519_sign(b"message", str(key))
    key.parent.chmod(0o755)  # readable but not writable by others: the guard passes
    ea._assert_key_private(str(key))


def test_windows_ed25519_key_or_folder_with_shared_acl_is_refused(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "ed.priv.pem"
    key.write_text("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")
    try:
        _win_hooks(trust, lambda p: SHARED if p == str(key) else OWNER_ONLY)
        with pytest.raises(ea.ExportSignError, match="Windows ACL"):
            ea._ed25519_sign(b"message", str(key))
        _win_hooks(trust, lambda p: SHARED if p == str(tmp_path) else OWNER_ONLY)
        with pytest.raises(ea.ExportSignError, match="Windows ACL"):
            ea._ed25519_sign(b"message", str(key))
        _win_hooks(trust, lambda p: OWNER_ONLY)
        ea._assert_key_private(str(key))
    finally:
        trust._reset_windows_acl_test_hooks()


@pytest.mark.skipif(os.name != "posix" or not hasattr(os, "geteuid") or os.geteuid() == 0, reason="POSIX permission model, non-root")
def test_key_under_a_writable_grandparent_is_refused_unless_sticky(tmp_path):
    grand = tmp_path / "grand"
    parent = grand / "keys"
    parent.mkdir(parents=True, mode=0o700)
    grand.chmod(0o755)
    key = parent / "ed.priv.pem"
    key.write_text("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")
    key.chmod(0o600)
    ea._assert_key_private(str(key))  # clean chain: accepted
    grand.chmod(0o777)  # another account could rename keys/ away and put its own in place
    with pytest.raises(ea.ExportSignError, match="above the signing key"):
        ea._assert_key_private(str(key))
    with pytest.raises(ea.ExportSignError, match="above the signing key"):
        ea._ed25519_sign(b"message", str(key))
    grand.chmod(0o1777)  # sticky, and the folder below it is ours: others cannot rename it
    ea._assert_key_private(str(key))
    grand.chmod(0o770)  # group-writable without sticky is refused too
    with pytest.raises(ea.ExportSignError, match="above the signing key"):
        ea._assert_key_private(str(key))
    grand.chmod(0o755)


@pytest.mark.skipif(os.name != "posix" or not hasattr(os, "geteuid"), reason="POSIX permission model")
def test_key_under_a_folder_owned_by_another_account_is_refused(tmp_path, monkeypatch):
    key = tmp_path / "keys" / "k.key"
    key.parent.mkdir(mode=0o700)
    key.write_text("0123456789abcdef" * 4 + "\n")
    key.chmod(0o600)
    ea._assert_key_private(str(key))
    real_lstat = os.lstat
    me = os.geteuid()

    def fake_lstat(path, *a, **kw):
        st = real_lstat(path, *a, **kw)
        if os.fspath(path) == str(tmp_path):
            return os.stat_result((st.st_mode, st.st_ino, st.st_dev, st.st_nlink, me + 12345, st.st_gid,
                                   st.st_size, int(st.st_atime), int(st.st_mtime), int(st.st_ctime)))
        return st

    monkeypatch.setattr(ea.os, "lstat", fake_lstat)
    with pytest.raises(ea.ExportSignError, match="owned by another account"):
        ea._assert_key_private(str(key))


def test_windows_key_under_a_writable_grandparent_is_refused(tmp_path):
    from zn_gate import evidence_trust as trust

    grand = tmp_path / "grand"
    parent = grand / "keys"
    parent.mkdir(parents=True)
    key = parent / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    users_delete_child = OWNER_ONLY + "(A;;0x40;;;BU)"  # FILE_DELETE_CHILD for Users
    users_write_dac = OWNER_ONLY + "(A;;WD;;;BU)"
    users_add_subdir_only = OWNER_ONLY + "(A;;0x4;;;BU)"  # can add folders but not replace one
    inherit_only = OWNER_ONLY + "(A;OICIIO;FA;;;BU)"  # applies to children, not to the folder
    try:
        for bad in (users_delete_child, users_write_dac):
            _win_hooks(trust, lambda p, bad=bad: bad if p == str(grand) else OWNER_ONLY)
            with pytest.raises(ea.ExportSignError, match="replace or rename"):
                ea.load_or_create_hmac_key(str(key), create=False)
        for ok in (users_add_subdir_only, inherit_only, OWNER_ONLY):
            _win_hooks(trust, lambda p, ok=ok: ok if p == str(grand) else OWNER_ONLY)
            assert len(ea.load_or_create_hmac_key(str(key), create=False)) == 32
        _win_hooks(trust, lambda p: (_ for _ in ()).throw(OSError("denied")) if p == str(grand) else OWNER_ONLY)
        with pytest.raises(ea.ExportSignError, match="could not be checked"):
            ea.load_or_create_hmac_key(str(key), create=False)
    finally:
        trust._reset_windows_acl_test_hooks()


def _make_key_under(base):
    keys = base / "keys"
    keys.mkdir(parents=True, mode=0o700)
    key = keys / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n")
    key.chmod(0o600)
    return key


@pytest.mark.skipif(os.name != "posix" or not hasattr(os, "geteuid") or os.geteuid() == 0, reason="POSIX permission model, non-root")
def test_key_path_through_a_symlink_in_a_writable_folder_is_refused(tmp_path):
    real = tmp_path / "real"
    real.mkdir(mode=0o755)
    _make_key_under(real)
    shared = tmp_path / "shared"
    shared.mkdir()
    (shared / "link").symlink_to(real)
    # The link is ours and sits in a stable folder: accepted.
    shared.chmod(0o755)
    ea._assert_key_private(str(shared / "link" / "keys" / "k.key"))
    # The folder holding the link can be changed by others (not sticky): refused.
    shared.chmod(0o777)
    with pytest.raises(ea.ExportSignError, match="symbolic link"):
        ea._assert_key_private(str(shared / "link" / "keys" / "k.key"))
    shared.chmod(0o755)


@pytest.mark.skipif(os.name != "posix" or not hasattr(os, "geteuid"), reason="POSIX permission model")
def test_key_path_through_a_symlink_of_another_owner_is_refused(tmp_path, monkeypatch):
    real = tmp_path / "real"
    real.mkdir(mode=0o755)
    _make_key_under(real)
    shared = tmp_path / "shared"
    shared.mkdir()
    link = shared / "link"
    link.symlink_to(real)
    shared.chmod(0o1777)  # sticky: fine for our own link
    ea._assert_key_private(str(link / "keys" / "k.key"))
    real_lstat = os.lstat
    me = os.geteuid()

    def fake_lstat(path, *a, **kw):
        st = real_lstat(path, *a, **kw)
        if os.fspath(path) == str(link):
            return os.stat_result((st.st_mode, st.st_ino, st.st_dev, st.st_nlink, me + 12345, st.st_gid,
                                   st.st_size, int(st.st_atime), int(st.st_mtime), int(st.st_ctime)))
        return st

    monkeypatch.setattr(ea.os, "lstat", fake_lstat)
    with pytest.raises(ea.ExportSignError, match="owned by another account"):
        ea._assert_key_private(str(link / "keys" / "k.key"))
    shared.chmod(0o755)


def test_windows_key_path_through_a_junction_checks_the_real_folders_too(tmp_path, monkeypatch):
    from zn_gate import evidence_trust as trust

    real = tmp_path / "real" / "keys"
    real.mkdir(parents=True)
    key = real / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    alias = tmp_path / "alias"  # stands for a junction that points at tmp_path/real
    real_realpath = os.path.realpath
    monkeypatch.setattr(
        trust.os.path, "realpath",
        lambda p, *a, **k: str(tmp_path / "real" / "keys") if str(p) == str(alias / "keys") else real_realpath(p, *a, **k),
    )
    writable = OWNER_ONLY + "(A;;0x40;;;BU)"
    try:
        _win_hooks(trust, lambda p: writable if p == str(tmp_path / "real") else OWNER_ONLY)
        with pytest.raises(ValueError, match="replace or rename"):
            trust.assert_ancestors_not_replaceable_windows(str(alias / "keys"))
        _win_hooks(trust, lambda p: OWNER_ONLY)
        trust.assert_ancestors_not_replaceable_windows(str(alias / "keys"))
    finally:
        trust._reset_windows_acl_test_hooks()


@pytest.mark.skipif(os.name != "posix", reason="POSIX symbolic links")
def test_key_path_with_a_dot_dot_after_a_symlink_is_refused(tmp_path):
    real = tmp_path / "real" / "deep"
    real.mkdir(parents=True, mode=0o700)
    key = tmp_path / "keys" / "k.key"
    key.parent.mkdir(mode=0o700)
    key.write_text("0123456789abcdef" * 4 + "\n")
    key.chmod(0o600)
    shared = tmp_path / "shared"
    shared.mkdir(mode=0o777)
    shared.chmod(0o777)
    (shared / "link").symlink_to(real)
    # shared/link/../../keys/k.key reads the key through a link that others can re-point; once
    # normalised it looks like tmp_path/keys/k.key, which is why the path is refused as written.
    sneaky = str(shared / "link" / ".." / ".." / "keys" / "k.key")
    assert os.path.samefile(sneaky, key)
    with pytest.raises(ea.ExportSignError, match="'..'"):
        ea._assert_key_private(sneaky)
    with pytest.raises(ea.ExportSignError, match="'..'"):
        ea.load_or_create_hmac_key(sneaky)
    shared.chmod(0o755)
    ea._assert_key_private(str(key))


def test_windows_key_path_with_a_dot_dot_is_refused(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    try:
        _win_hooks(trust, lambda p: OWNER_ONLY)
        for bad in (str(tmp_path) + "/link/../k.key", str(tmp_path) + "\\link\\..\\k.key"):
            with pytest.raises(ea.ExportSignError, match="'..'"):
                ea.load_or_create_hmac_key(bad, create=False)
        assert len(ea.load_or_create_hmac_key(str(key), create=False)) == 32
    finally:
        trust._reset_windows_acl_test_hooks()


# --- Windows tools come from the kernel's SystemRoot link, never from the SystemRoot variable ---

KERNEL_PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"


def _plant_windows_tools(tmp_path):
    evil = tmp_path / "evil-root"
    for rel in ("System32/whoami.exe", "System32/icacls.exe", "System32/WindowsPowerShell/v1.0/powershell.exe"):
        p = evil / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("planted", encoding="utf-8")
    return evil


def test_windows_acl_tools_ignore_a_hostile_systemroot(tmp_path, monkeypatch):
    from zn_gate import _winacl
    from zn_gate import evidence_trust as trust

    evil = _plant_windows_tools(tmp_path)
    monkeypatch.setenv("SystemRoot", str(evil))
    monkeypatch.setenv("windir", str(evil))
    monkeypatch.setattr(_winacl, "system_powershell", lambda: KERNEL_PS)
    calls = []

    def fake_run(argv, **kw):
        calls.append((list(argv), dict(kw.get("env") or {})))
        script = argv[-1]
        if "WindowsIdentity" in script:
            out = OWNER_SID
        elif "GetSecurityDescriptorSddlForm" in script:
            out = OWNER_ONLY
        else:
            out = ""
        return subprocess.CompletedProcess(argv, 0, stdout=out, stderr="")

    monkeypatch.setattr(_winacl.subprocess, "run", fake_run)
    trust._set_windows_acl_test_hooks(platform="nt")
    try:
        assert trust._current_windows_user_sid() == OWNER_SID
        assert trust._read_windows_sddl(str(tmp_path)).endswith(OWNER_ONLY)
        trust._set_windows_owner_only_dir_acl(str(tmp_path), OWNER_SID)
        assert trust.sddl_owner_only_violation(trust._read_windows_sddl(str(tmp_path)), OWNER_SID) is None
    finally:
        trust._reset_windows_acl_test_hooks()
    assert len(calls) == 4
    for argv, env in calls:
        assert argv[0] == KERNEL_PS
        assert env["SystemRoot"] == "C:\\Windows"
        assert not any(str(evil) in a for a in argv)
        assert str(evil) not in env.values()
    assert not hasattr(trust, "_windows_system_tool")


def test_system_powershell_is_resolved_through_the_kernel_link_not_the_environment(tmp_path, monkeypatch):
    import types

    from zn_gate import _winacl

    evil = _plant_windows_tools(tmp_path)
    monkeypatch.setenv("SystemRoot", str(evil))
    asked = []

    def fake_realpath(p):
        asked.append(p)
        return "\\\\?\\" + KERNEL_PS

    fake_os = types.SimpleNamespace(name="nt", environ=os.environ,
                                    path=types.SimpleNamespace(realpath=fake_realpath, isfile=lambda p: True))
    monkeypatch.setattr(_winacl, "os", fake_os)
    assert _winacl.system_powershell() == KERNEL_PS
    assert asked == ["\\\\?\\GLOBALROOT\\SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"]
    # Only the kernel link is followed: what it resolves to must still look like a System32 PowerShell.
    fake_os.path.realpath = lambda p: "\\\\?\\C:\\planted\\powershell.exe"
    assert _winacl.system_powershell() is None
    assert all("GLOBALROOT" in p for p in asked)


def test_windows_tool_child_gets_systemroot_from_the_resolved_path(monkeypatch, tmp_path):
    from zn_gate import _winacl

    monkeypatch.setenv("SystemRoot", str(tmp_path / "evil-root"))
    seen = {}

    def fake_run(argv, **kw):
        seen.update(kw["env"])
        return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

    monkeypatch.setattr(_winacl.subprocess, "run", fake_run)
    _winacl._default_run("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", [], {})
    assert seen["SystemRoot"] == "D:\\Win"
    assert _winacl.windows_dir_of(str(tmp_path / "x.exe")) is None


@pytest.mark.skipif(os.name != "nt", reason="real Windows ACL tools")
def test_windows_real_tools_ignore_a_hostile_systemroot(tmp_path, monkeypatch):
    from zn_gate import _winacl
    from zn_gate import evidence_trust as trust

    evil = _plant_windows_tools(tmp_path)
    monkeypatch.setenv("SystemRoot", str(evil))
    trust._reset_windows_acl_test_hooks()
    sid = trust._current_windows_user_sid()
    assert _winacl._SID_RE.match(sid)
    assert str(evil) not in (_winacl.system_powershell() or "")
    d = trust.make_private_tempdir("zn-test-")
    try:
        assert _winacl.problems(trust._read_windows_sddl(d), sid, _winacl.local_account_sids) == []
    finally:
        shutil.rmtree(d, ignore_errors=True)
        trust._reset_windows_acl_test_hooks()


# --- The openssl fallback's temporary folder is made owner-only and checked first ---


def _shared_temp(monkeypatch, tmp_path):
    import tempfile

    base = tmp_path / "shared-temp"
    base.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(base))
    return base


def test_windows_private_tempdir_gets_an_owner_only_acl_before_use(tmp_path, monkeypatch):
    from zn_gate import evidence_trust as trust

    base = _shared_temp(monkeypatch, tmp_path)
    fixed = set()

    def set_acl(d, sid):
        assert os.listdir(d) == [] and sid == OWNER_SID
        fixed.add(d)

    trust._set_windows_acl_test_hooks(
        platform="nt", user_sid=lambda: OWNER_SID, set_dir_acl=set_acl,
        read_sddl=lambda p: OWNER_ONLY if p in fixed else SHARED,
    )
    try:
        d = trust.make_private_tempdir("zn-ed25519-")
        assert fixed == {d} and os.path.dirname(d) == str(base)
    finally:
        trust._reset_windows_acl_test_hooks()


@pytest.mark.parametrize("failure", ["cannot-set", "still-shared"])
def test_windows_private_tempdir_fails_closed_and_is_removed(tmp_path, monkeypatch, failure):
    from zn_gate import evidence_trust as trust

    base = _shared_temp(monkeypatch, tmp_path)

    def set_acl(d, sid):
        if failure == "cannot-set":
            raise OSError("access denied")

    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID, set_dir_acl=set_acl,
                                      read_sddl=lambda p: SHARED)
    try:
        with pytest.raises(ValueError, match="Refused temporary folder|grants access"):
            trust.make_private_tempdir("zn-ed25519-")
    finally:
        trust._reset_windows_acl_test_hooks()
    assert os.listdir(base) == []


def _force_openssl_fallback(monkeypatch):
    for mod in ("cryptography", "cryptography.hazmat.primitives.asymmetric.ed25519",
                "cryptography.hazmat.primitives.serialization"):
        monkeypatch.setitem(sys.modules, mod, None)
    monkeypatch.setattr(ea, "_find_openssl", lambda: "C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe")


@pytest.mark.parametrize("op", ["sign", "verify"])
def test_windows_openssl_fallback_refuses_a_temp_folder_it_cannot_make_private(tmp_path, monkeypatch, op):
    from zn_gate import evidence_trust as trust

    base = _shared_temp(monkeypatch, tmp_path)
    _force_openssl_fallback(monkeypatch)
    ran = []
    monkeypatch.setattr(ea.subprocess, "run", lambda *a, **k: ran.append(a))
    keys = tmp_path / "keys"
    keys.mkdir()
    key = keys / ("ed.priv.pem" if op == "sign" else "ed.pub.pem")
    key.write_text("-----BEGIN %s KEY-----\nAAAA\n-----END %s KEY-----\n" % (("PRIVATE",) * 2 if op == "sign" else ("PUBLIC",) * 2),
                   encoding="utf-8")

    def set_acl(d, sid):
        raise OSError("access denied")

    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID, set_dir_acl=set_acl,
                                      read_sddl=lambda p: SHARED if p.startswith(str(base)) else OWNER_ONLY)
    try:
        with pytest.raises(ea.ExportSignError, match="Cannot use openssl"):
            if op == "sign":
                ea._ed25519_sign(b"export statement", str(key))
            else:
                ea._ed25519_verify(b"export statement", ea._b64u_encode(b"\x01" * 64), "0" * 16, str(key))
    finally:
        trust._reset_windows_acl_test_hooks()
    assert ran == [] and os.listdir(base) == []


def test_windows_openssl_fallback_writes_the_message_only_after_the_acl_is_checked(tmp_path, monkeypatch):
    from zn_gate import evidence_trust as trust

    base = _shared_temp(monkeypatch, tmp_path)
    _force_openssl_fallback(monkeypatch)
    keys = tmp_path / "keys"
    keys.mkdir()
    key = keys / "ed.priv.pem"
    key.write_text("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n", encoding="utf-8")
    fixed = set()
    seen = []

    def set_acl(d, sid):
        assert os.listdir(d) == []
        fixed.add(d)

    def fake_run(argv, **kw):
        tmp_dirs = os.listdir(base)
        seen.append(tmp_dirs)
        assert len(tmp_dirs) == 1 and os.path.join(str(base), tmp_dirs[0]) in fixed
        return subprocess.CompletedProcess(argv, 1, stdout=b"", stderr=b"")

    monkeypatch.setattr(ea.subprocess, "run", fake_run)
    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID, set_dir_acl=set_acl,
                                      read_sddl=lambda p: SHARED if p.startswith(str(base)) and p not in fixed else OWNER_ONLY)
    try:
        with pytest.raises(ea.ExportSignError, match="Could not derive"):
            ea._ed25519_sign(b"export statement", str(key))
    finally:
        trust._reset_windows_acl_test_hooks()
    assert len(seen) == 1 and os.listdir(base) == []


# --- The HMAC key is written in full or not at all ---


def test_new_hmac_key_is_written_in_full_despite_short_writes(tmp_path, monkeypatch):
    real_write = os.write
    sizes = []

    def short_write(fd, data):
        sizes.append(len(data))
        return real_write(fd, bytes(data[:7]))

    key = tmp_path / "keys" / "k.key"
    monkeypatch.setattr(ea.os, "write", short_write)
    created = ea.load_or_create_hmac_key(str(key))
    monkeypatch.undo()
    assert len(sizes) > 1
    assert key.read_bytes() == (created.hex() + "\n").encode("ascii")
    assert ea.load_or_create_hmac_key(str(key), create=False) == created


@pytest.mark.parametrize("mode", ["error", "zero"])
def test_failed_hmac_key_write_removes_the_partial_key(tmp_path, monkeypatch, mode):
    real_write = os.write
    calls = []

    def failing_write(fd, data):
        calls.append(len(data))
        if len(calls) == 1:
            return real_write(fd, bytes(data[:5]))
        if mode == "error":
            raise OSError(28, "No space left on device")
        return 0

    key = tmp_path / "keys" / "k.key"
    monkeypatch.setattr(ea.os, "write", failing_write)
    with pytest.raises(ea.ExportSignError, match="Cannot write signing key"):
        ea.load_or_create_hmac_key(str(key))
    monkeypatch.undo()
    assert not key.exists()


def test_checkpoint_local_sids_hook_result_is_validated():
    from zn_gate import evidence_checkpoints as ck

    good = {"LA": "S-1-5-21-1-2-3-500", "LG": "S-1-5-21-1-2-3-501"}
    try:
        ck._set_windows_acl_test_hooks(local_sids=lambda: good)
        assert ck._local_windows_account_sids() == good
        for bad in (None, ["LA"], {"LA": 500}, "S-1-5-21-1-2-3-500"):
            ck._set_windows_acl_test_hooks(local_sids=lambda bad=bad: bad)
            assert ck._local_windows_account_sids() is None
    finally:
        ck._reset_windows_acl_test_hooks()


# --- SDDL aliases: the built-in Administrator account (LA) as the current account ---
# Windows writes this machine's Administrator (RID 500) as LA in SDDL, also when it is the account
# running zn (for example a CI runner). It must count as the current account only when the system
# says LA is that SID; any other case is refused.

MACHINE = "S-1-5-21-1000-2000-3000"
LOCAL_ADMIN = MACHINE + "-500"
LOCAL_GUEST = MACHINE + "-501"
DOMAIN_ADMIN = "S-1-5-21-7-8-9-500"
ADMIN_OWNED = "O:LAG:SYD:PAI(A;OICI;FA;;;LA)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;OW)(A;OICI;FA;;;CO)"
# A temp folder of the Administrator: it may create and replace folders in it.
ADMIN_TEMP = "O:LAG:SYD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)"


def _local_sids():
    return {"LA": LOCAL_ADMIN, "LG": LOCAL_GUEST}


def test_alias_la_counts_as_the_current_account_only_when_the_system_says_so():
    from zn_gate import evidence_trust as trust

    assert trust.sddl_owner_only_violation(ADMIN_OWNED, LOCAL_ADMIN, _local_sids) is None
    # Another account, a domain Administrator (also RID 500), or unknown machine SIDs: LA is someone else.
    assert trust.sddl_owner_only_violation(ADMIN_OWNED, OWNER_SID, _local_sids) == "LA"
    assert trust.sddl_owner_only_violation(ADMIN_OWNED, DOMAIN_ADMIN, _local_sids) == "LA"
    for local in (None, lambda: None, lambda: {}, lambda: {"LA": LOCAL_GUEST, "LG": LOCAL_ADMIN}):
        assert trust.sddl_owner_only_violation(ADMIN_OWNED, LOCAL_ADMIN, local) == "LA"
    # LG (the Guest account) is never the Administrator.
    assert trust.sddl_owner_only_violation(ADMIN_OWNED + "(A;;FA;;;LG)", LOCAL_ADMIN, _local_sids) == "LG"
    # Other aliases are still other accounts.
    for other in ("BU", "AU", "WD", "IU", "DA", "ZZ"):
        assert trust.sddl_owner_only_violation(ADMIN_OWNED + f"(A;;FR;;;{other})", LOCAL_ADMIN, _local_sids) == other


def test_windows_administrator_account_can_create_and_use_an_hmac_key(tmp_path):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "keys" / "k.key"
    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: LOCAL_ADMIN, local_sids=_local_sids,
                                      set_dir_acl=lambda d, sid: None,
                                      read_sddl=lambda p: ADMIN_OWNED if p.startswith(str(tmp_path)) else ADMIN_TEMP)
    try:
        created = ea.load_or_create_hmac_key(str(key))
        assert ea.load_or_create_hmac_key(str(key), create=False) == created
        d = trust.make_private_tempdir("zn-ed25519-")
        shutil.rmtree(d, ignore_errors=True)
    finally:
        trust._reset_windows_acl_test_hooks()


@pytest.mark.parametrize("me,local", [
    (OWNER_SID, _local_sids),             # LA is another account
    (DOMAIN_ADMIN, _local_sids),          # a domain Administrator is not this machine's
    (LOCAL_ADMIN, lambda: None),          # this machine's SIDs are unknown
    (LOCAL_ADMIN, lambda: ["LA"]),        # a malformed answer counts as unknown
])
def test_windows_key_and_folders_writable_by_another_la_are_refused(tmp_path, me, local):
    from zn_gate import evidence_trust as trust

    key = tmp_path / "k.key"
    key.write_text("0123456789abcdef" * 4 + "\n", encoding="utf-8")
    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: me, local_sids=local,
                                      set_dir_acl=lambda d, sid: None, read_sddl=lambda p: ADMIN_OWNED)
    try:
        with pytest.raises(ea.ExportSignError, match="LA"):
            ea.load_or_create_hmac_key(str(key), create=False)
        with pytest.raises(ValueError, match="LA"):
            trust.assert_ancestors_not_replaceable_windows(str(tmp_path))
    finally:
        trust._reset_windows_acl_test_hooks()


def test_windows_ancestor_writable_by_the_administrator_running_zn_is_accepted(tmp_path):
    from zn_gate import evidence_trust as trust

    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: LOCAL_ADMIN, local_sids=_local_sids,
                                      read_sddl=lambda p: ADMIN_TEMP)
    try:
        trust.assert_ancestors_not_replaceable_windows(str(tmp_path))
    finally:
        trust._reset_windows_acl_test_hooks()
    # The same folder, with an extra entry letting Users replace folders in it, is refused.
    trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: LOCAL_ADMIN, local_sids=_local_sids,
                                      read_sddl=lambda p: ADMIN_TEMP + "(A;OICI;0x1301bf;;;BU)")
    try:
        with pytest.raises(ValueError, match="lets BU replace"):
            trust.assert_ancestors_not_replaceable_windows(str(tmp_path))
    finally:
        trust._reset_windows_acl_test_hooks()


def test_trust_local_sids_hook_result_is_validated():
    from zn_gate import evidence_trust as trust

    try:
        trust._set_windows_acl_test_hooks(local_sids=_local_sids)
        assert trust._local_windows_account_sids() == _local_sids()
        for bad in (None, ["LA"], {"LA": 500}, "S-1-5-21-1-2-3-500"):
            trust._set_windows_acl_test_hooks(local_sids=lambda bad=bad: bad)
            assert trust._local_windows_account_sids() is None
    finally:
        trust._reset_windows_acl_test_hooks()


OTHER_OWNER = "S-1-5-21-111-222-333-1002"


def test_windows_key_owned_by_another_account_is_refused(tmp_path):
    from zn_gate import evidence_trust as trust

    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    key_file = key_dir / "export.key"
    key_file.write_text("x", encoding="utf-8")
    other_owned = OWNER_ONLY.replace("O:" + OWNER_SID, "O:" + OTHER_OWNER, 1)
    no_owner = OWNER_ONLY.split("G:SY", 1)[1]
    try:
        for sddl, why in ((other_owned, "owner is " + OTHER_OWNER), (no_owner, "owner is unknown")):
            trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID, read_sddl=lambda p, s=sddl: s)
            for target, is_dir in ((key_file, False), (key_dir, True)):
                with pytest.raises(ValueError, match=why):
                    trust.assert_owner_only_access(target, is_dir=is_dir)
        # SYSTEM and Administrators may own the key (an elevated shell creates files owned by Administrators).
        for owner in ("SY", "BA"):
            sddl = OWNER_ONLY.replace("O:" + OWNER_SID, "O:" + owner, 1)
            trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID, read_sddl=lambda p, s=sddl: s)
            trust.assert_owner_only_access(key_file)
            trust.assert_owner_only_access(key_dir, is_dir=True)
    finally:
        trust._reset_windows_acl_test_hooks()


def test_windows_folder_above_key_owned_by_another_account_is_refused(tmp_path):
    from zn_gate import evidence_trust as trust

    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    above = str(tmp_path)
    other_owned = OWNER_ONLY.replace("O:" + OWNER_SID, "O:" + OTHER_OWNER, 1)
    no_owner = OWNER_ONLY.split("G:SY", 1)[1]
    try:
        for sddl, why in ((other_owned, "owned by " + OTHER_OWNER), (no_owner, "owner of .* is unknown")):
            trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID,
                                              read_sddl=lambda p, s=sddl: s if p == above else OWNER_ONLY)
            with pytest.raises(ValueError, match=why):
                trust.assert_ancestors_not_replaceable_windows(key_dir)
        # TrustedInstaller, SYSTEM and Administrators own system folders such as C:\ and C:\Users.
        for owner in ("SY", "BA", trust.SID_TRUSTED_INSTALLER):
            sddl = OWNER_ONLY.replace("O:" + OWNER_SID, "O:" + owner, 1)
            trust._set_windows_acl_test_hooks(platform="nt", user_sid=lambda: OWNER_SID,
                                              read_sddl=lambda p, s=sddl: s)
            trust.assert_ancestors_not_replaceable_windows(key_dir)
    finally:
        trust._reset_windows_acl_test_hooks()


def test_export_file_bytes_equal_the_signed_bytes_for_a_lone_surrogate(tmp_path):
    from zn_gate import cli as zcli

    content = "{\"note\": \"a\\ud800 b \udc80\"}\n"
    expected = content.encode("utf-8", errors="replace")
    out = tmp_path / "export.json"
    zcli._write_export_output(str(out), expected)
    assert out.read_bytes() == expected


def test_export_writer_takes_text_with_the_same_encoding_as_bytes(tmp_path):
    from zn_gate import cli as zcli

    text = "{\"note\": \"a \udc80 b\"}\n"
    out = tmp_path / "export.json"
    zcli._write_export_output(str(out), text)
    assert out.read_bytes() == text.encode("utf-8", errors="replace")


def test_windows_openssl_owned_by_an_ordinary_account_is_not_trusted():
    from zn_gate import evidence_trust as trust

    safe_dacl = "D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)"
    for owner in ("SY", "BA", trust.SID_TRUSTED_INSTALLER):
        assert trust.sddl_write_by_untrusted_principal("O:" + owner + "G:SY" + safe_dacl) is None
        assert trust.sddl_write_by_untrusted_principal("O:" + owner + "G:SY" + safe_dacl, is_dir=True) is None
    # An otherwise safe DACL with an untrusted owner: that owner can re-permission and replace the binary.
    assert trust.sddl_write_by_untrusted_principal("O:" + OTHER_OWNER + "G:SY" + safe_dacl) == OTHER_OWNER
    assert trust.sddl_write_by_untrusted_principal("O:BUG:SY" + safe_dacl, is_dir=True) == "BU"
    assert trust.sddl_write_by_untrusted_principal(safe_dacl) == "unknown owner"


