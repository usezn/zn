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


@pytest.mark.skipif(shutil.which("openssl") is None, reason="openssl not on PATH")
def test_ed25519_sign_and_verify_with_openssl(tmp_path):
    _seed_ledger(tmp_path / "evidence.jsonl")
    priv_pem = tmp_path / "ed25519.priv.pem"
    pub_pem = tmp_path / "ed25519.pub.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", str(priv_pem)], check=True)
    subprocess.run(["openssl", "pkey", "-in", str(priv_pem), "-pubout", "-out", str(pub_pem)], check=True)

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
                "agent_environment": "codex",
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
    assert doc["by_agent"]["codex"]["total"] == 120
