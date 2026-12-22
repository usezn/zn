"""Round trip for a hybrid key pair and an evidence pack signature.

Covers generate_hybrid_key_pair, sign_hybrid, sign_evidence_pack and
verify_evidence_pack_signature: a pack signed with a fresh key pair verifies,
and changing one byte makes verification fail.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest

from zn_gate import evidence_checkpoints as ck

PACK_CONTENT = b'{"example": "small evidence pack", "host": "agent.example.com"}\n'
TIP_HASH = "a" * 64


def _backend() -> dict[str, Any]:
    backend = ck.probe_backend()
    if not backend["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    return backend


def _write_key_pair(key_dir: Path, kp: dict[str, Any]) -> None:
    ck.ensure_private_dir(key_dir)
    ck.secure_private_key_dir(key_dir)
    for name, content in (
        (ck.KEY_FILES["ed_priv"], kp["ed_priv_pem"]),
        (ck.KEY_FILES["ed_pub"], kp["ed_pub_pem"]),
        (ck.KEY_FILES["mldsa_priv"], kp["mldsa_priv_pem"]),
        (ck.KEY_FILES["mldsa_pub"], kp["mldsa_pub_pem"]),
    ):
        ck.write_file_exclusive(key_dir / name, content, ck.FILE_MODE)


def _sign_pack(tmp_path: Path, backend: dict[str, Any]) -> tuple[Path, Path, dict[str, Any]]:
    kp = ck.generate_hybrid_key_pair(backend)
    key_dir = tmp_path / "keys"
    _write_key_pair(key_dir, kp)
    pack_dir = tmp_path / "pack"
    pack_dir.mkdir()
    (pack_dir / "manifest.json").write_bytes(PACK_CONTENT)
    res = ck.sign_evidence_pack(
        out_dir=str(pack_dir),
        manifest_sha256=hashlib.sha256(PACK_CONTENT).hexdigest(),
        chain_records=1,
        chain_tip_record_hash=TIP_HASH,
        key_dir=str(key_dir),
    )
    assert res["signed"] is True, res.get("note")
    assert res["key_fingerprint"] == kp["key_fingerprint"]
    return key_dir, pack_dir, kp


def _verify(pack_dir: Path, key_dir: Path, tmp_path: Path) -> dict[str, Any]:
    manifest = (pack_dir / "manifest.json").read_bytes()
    return ck.verify_evidence_pack_signature(
        pack_dir=str(pack_dir),
        manifest_sha256=hashlib.sha256(manifest).hexdigest(),
        chain_records=1,
        chain_tip_record_hash=TIP_HASH,
        default_zn_dir=str(tmp_path / "zn-home"),
        key_dir=str(key_dir),
        require_signature=True,
    )


def test_sign_hybrid_round_trip_with_generated_key_pair(tmp_path: Path) -> None:
    backend = _backend()
    kp = ck.generate_hybrid_key_pair(backend)
    key_dir = tmp_path / "keys"
    _write_key_pair(key_dir, kp)
    msg = b"example signing input"
    sigs = ck.sign_hybrid(
        msg,
        str(key_dir / ck.KEY_FILES["ed_priv"]),
        str(key_dir / ck.KEY_FILES["mldsa_priv"]),
        backend,
    )
    ed_sig = ck.decode_canonical_base64(sigs["ed25519"], ck.ED25519_SIG_LEN)
    ml_sig = ck.decode_canonical_base64(sigs["ml_dsa_65"], ck.MLDSA65_SIG_LEN)
    assert ed_sig is not None and ml_sig is not None
    assert ck.verify_hybrid(msg, kp["ed_pub_pem"], kp["mldsa_pub_pem"], ed_sig, ml_sig, backend)
    assert not ck.verify_hybrid(b"example signing inpuT", kp["ed_pub_pem"], kp["mldsa_pub_pem"], ed_sig, ml_sig, backend)


def test_signed_pack_verifies_with_trusted_key(tmp_path: Path) -> None:
    backend = _backend()
    key_dir, pack_dir, kp = _sign_pack(tmp_path, backend)
    res = _verify(pack_dir, key_dir, tmp_path)
    assert res["exit_code"] == 0, res.get("error")
    assert res["present"] is True
    assert res["trusted"] is True
    assert res["key_fingerprint"] == kp["key_fingerprint"]


def test_one_flipped_pack_byte_fails_verification(tmp_path: Path) -> None:
    backend = _backend()
    key_dir, pack_dir, _kp = _sign_pack(tmp_path, backend)
    manifest = pack_dir / "manifest.json"
    raw = bytearray(manifest.read_bytes())
    raw[0] ^= 0x01
    manifest.write_bytes(bytes(raw))
    res = _verify(pack_dir, key_dir, tmp_path)
    assert res["exit_code"] == 1
    assert "manifest_sha256 does not match" in res["error"]


def test_one_flipped_signed_field_byte_fails_hybrid_verification(tmp_path: Path) -> None:
    backend = _backend()
    key_dir, pack_dir, _kp = _sign_pack(tmp_path, backend)
    sig_path = pack_dir / ck.PACK_SIG_NAME
    record = json.loads(sig_path.read_text(encoding="utf-8"))
    ts = record["signed_at_utc"]
    # Change one digit of the signed timestamp; the record stays well formed.
    record["signed_at_utc"] = ts[:3] + ("1" if ts[3] != "1" else "2") + ts[4:]
    sig_path.write_bytes((ck.canonical_json(record) + "\n").encode("utf-8"))
    res = _verify(pack_dir, key_dir, tmp_path)
    assert res["exit_code"] == 1
    assert "hybrid signature verification failed" in res["error"]
