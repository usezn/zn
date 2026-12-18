"""Tests for hybrid Ed25519 + ML-DSA-65 signed evidence checkpoints and cross-runtime Node/Python interop."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from zn_gate import evidence, evidence_checkpoints as ck, evidence_pack

REPO_ROOT = Path(__file__).resolve().parents[3]
NODE_CLI = REPO_ROOT / "packages" / "zn-gate" / "bin" / "cli.js"
VECTORS_PATH = REPO_ROOT / "packages" / "zn-gate" / "test" / "fixtures" / "checkpoint-vectors.json"


def _make_ledger(dir_path: Path, count: int = 3) -> str:
    ledger = str(dir_path / "evidence.jsonl")
    for i in range(count):
        evidence.log_evidence(
            {"agent": "py-agent", "action": "tool_call", "verdict": "allow", "payload": f"py-event-{i}"},
            file_path=ledger,
        )
    return ledger


def _flip_first_bit_b64(b64: str) -> str:
    raw = bytearray(base64.b64decode(b64))
    raw[0] ^= 0x01
    return base64.b64encode(bytes(raw)).decode("ascii")


def test_shared_fixed_vectors() -> None:
    vec = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))
    ed_der = ck.decode_canonical_pem(vec["ed25519_spki_pem"], "PUBLIC KEY", ck.ED25519_SPKI_LEN)
    ml_der = ck.decode_canonical_pem(vec["ml_dsa_65_spki_pem"], "PUBLIC KEY", ck.MLDSA65_SPKI_LEN)
    assert ed_der is not None and ml_der is not None
    assert ck.compute_key_fingerprint(ed_der, ml_der) == vec["key_fingerprint"]
    assert ck.key_id_from_fingerprint(vec["key_fingerprint"]) == vec["key_id"]

    assert ck.canonical_json(vec["checkpoint"]["body"]) == vec["checkpoint"]["canonical_body"]
    ck_in = ck.checkpoint_signing_input(vec["checkpoint"]["body"])
    assert hashlib.sha256(ck_in).hexdigest() == vec["checkpoint"]["signing_input_sha256"]
    parsed_ck = ck.parse_and_validate_checkpoint_line(vec["checkpoint"]["canonical_line"])
    assert parsed_ck["ok"], parsed_ck.get("error")

    assert ck.canonical_json(vec["pack_sig"]["body"]) == vec["pack_sig"]["canonical_body"]
    pk_in = ck.pack_signing_input(vec["pack_sig"]["body"])
    assert hashlib.sha256(pk_in).hexdigest() == vec["pack_sig"]["signing_input_sha256"]
    parsed_pk = ck.parse_and_validate_pack_sig(vec["pack_sig"]["canonical_line"] + "\n")
    assert parsed_pk["ok"], parsed_pk.get("error")

    backend = ck.probe_backend()
    if backend["available"]:
        assert ck.verify_hybrid(
            parsed_ck["signing_input"],
            vec["ed25519_spki_pem"],
            vec["ml_dsa_65_spki_pem"],
            parsed_ck["ed_sig"],
            parsed_ck["ml_sig"],
            backend,
        )
        bad_ml = bytearray(parsed_ck["ml_sig"])
        bad_ml[0] ^= 0x01
        assert not ck.verify_hybrid(
            parsed_ck["signing_input"],
            vec["ed25519_spki_pem"],
            vec["ml_dsa_65_spki_pem"],
            parsed_ck["ed_sig"],
            bytes(bad_ml),
            backend,
        )
        assert ck.verify_hybrid(
            parsed_pk["signing_input"],
            vec["ed25519_spki_pem"],
            vec["ml_dsa_65_spki_pem"],
            parsed_pk["ed_sig"],
            parsed_pk["ml_sig"],
            backend,
        )


def test_strict_validators_conditions_3_and_4() -> None:
    vec = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))

    # non-canonical PEM (CRLF, missing trailing LF, bad line wrapping)
    assert ck.decode_canonical_pem(vec["ed25519_spki_pem"].replace("\n", "\r\n"), "PUBLIC KEY", ck.ED25519_SPKI_LEN) is None
    assert ck.decode_canonical_pem(vec["ed25519_spki_pem"].rstrip("\n"), "PUBLIC KEY", ck.ED25519_SPKI_LEN) is None
    ml_body = "".join(vec["ml_dsa_65_spki_pem"].splitlines()[1:-1])
    bad_wrap = f"-----BEGIN PUBLIC KEY-----\n{ml_body}\n-----END PUBLIC KEY-----\n"
    assert ck.decode_canonical_pem(bad_wrap, "PUBLIC KEY", ck.MLDSA65_SPKI_LEN) is None

    # non-canonical base64 (non-zero trailing padding bits)
    ed64 = b"\x41" * 64
    canon_b64 = base64.b64encode(ed64).decode("ascii")
    assert ck.decode_canonical_base64(canon_b64, 64) == ed64
    idx = canon_b64.index("=") - 1
    alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    non_canon = canon_b64[:idx] + alpha[(alpha.index(canon_b64[idx]) + 1) % 64] + canon_b64[idx + 1 :]
    assert base64.b64decode(non_canon) == ed64
    assert ck.decode_canonical_base64(non_canon, 64) is None

    # Strict calendar dates (re.fullmatch rejects trailing newline)
    assert ck.is_valid_utc_timestamp("2026-12-10T07:00:00Z")
    assert ck.is_valid_utc_timestamp("2024-02-29T23:59:59Z")
    assert not ck.is_valid_utc_timestamp("2026-02-29T00:00:00Z")
    assert not ck.is_valid_utc_timestamp("2026-99-01T00:00:00Z")
    assert not ck.is_valid_utc_timestamp("2026-12-10T07:00:00Z\n")

    # Round-trip rejects extra spaces, 1.0, duplicate keys, unknown field, > 2^53 - 1
    line = vec["checkpoint"]["canonical_line"]
    assert not ck.parse_and_validate_checkpoint_line(line.replace(":", ": ", 1))["ok"]
    assert not ck.parse_and_validate_checkpoint_line(line.replace('"version":1', '"version":1.0'))["ok"]
    assert not ck.parse_and_validate_checkpoint_line(line.replace('"version":1', '"version":1,"version":1'))["ok"]
    assert not ck.parse_and_validate_checkpoint_line(line.replace('"version":1', '"extra":1,"version":1'))["ok"]
    assert not ck.parse_and_validate_checkpoint_line(line.replace('"record_count":42', '"record_count":9007199254740992'))["ok"]


def test_keygen_verify_tamper_anchor_and_exit_3(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    if not ck.probe_backend()["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = _make_ledger(tmp_path, 3)
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)

    # Missing backend -> exit 3 without touching disk
    monkeypatch.setenv("ZN_TEST_DISABLE_MLDSA", "1")
    r3 = ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert r3["exit_code"] == 3
    assert not os.path.exists(key_dir)
    monkeypatch.delenv("ZN_TEST_DISABLE_MLDSA")

    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 0, kg.get("error")
    assert kg["initial_checkpoint"]["record_count"] == 3

    v1 = ck.verify_checkpoints(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        sidecar_path=sidecar,
        key_dir=key_dir,
        expect_key=kg["key_fingerprint"],
    )
    assert v1["exit_code"] == 0, v1.get("error")

    # Anchor file + inline anchor
    anchor_file = tmp_path / "anchor.jsonl"
    anchor_file.write_text(v1["latest_line"] + "\n", encoding="utf-8")
    assert ck.verify_checkpoints(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        sidecar_path=sidecar,
        key_dir=key_dir,
        anchor=str(anchor_file),
    )["exit_code"] == 0

    # Ledger rewrite with intact sidecar -> caught unconditionally by step 8f
    orig_ledger = Path(ledger).read_text(encoding="utf-8")
    os.unlink(ledger)
    _make_ledger(tmp_path, 3)
    v_rew = ck.verify_checkpoints(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        sidecar_path=sidecar,
        key_dir=key_dir,
    )
    assert v_rew["exit_code"] == 1
    assert "tip_record_hash does not match ledger record" in v_rew["error"]
    Path(ledger).write_text(orig_ledger, encoding="utf-8")

    # Truncated-tail recovery procedure
    with open(sidecar, "a", encoding="utf-8") as fh:
        fh.write('{"algorithm":"ed25519+ml-dsa-65","cut')
    v_trunc = ck.verify_checkpoints(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        sidecar_path=sidecar,
        key_dir=key_dir,
    )
    assert v_trunc["exit_code"] == 1
    assert v_trunc.get("truncated_tail") is True
    assert "Recovery procedure:" in v_trunc["error"]
    assert "keygen --rotate" in v_trunc["error"]


def test_rotation_handoff_and_partial_step4_recovery(tmp_path: Path) -> None:
    backend = ck.probe_backend()
    if not backend["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = _make_ledger(tmp_path, 3)
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)

    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 0
    k1_fp = kg["key_fingerprint"]

    # Crash after Step 2 (handoff written, K1 still active)
    stop2 = ck.rotate_keys(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        key_dir=key_dir,
        sidecar_path=sidecar,
        _stop_after_step=2,
    )
    assert stop2["exit_code"] == 0
    k2_fp = stop2["pending_fingerprint"]

    # refuse signing after terminal handoff
    refused = ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert refused["exit_code"] == 1
    assert "incomplete key rotation" in refused["error"].lower()

    # simulate partial Step 4 (archive K1, replace 2 of 4 files)
    k1_pub = ck.load_trusted_key_map(key_dir)[k1_fp]
    tdir = Path(key_dir) / "trusted" / k1_pub["key_id"]
    tdir.mkdir(parents=True, exist_ok=True)
    (tdir / "ed25519.pub").write_text(k1_pub["ed_pub_pem"], encoding="utf-8")
    (tdir / "mldsa65.pub").write_text(k1_pub["mldsa_pub_pem"], encoding="utf-8")
    os.replace(os.path.join(key_dir, ck.PENDING_FILES["ed_priv"]), os.path.join(key_dir, ck.KEY_FILES["ed_priv"]))
    os.replace(os.path.join(key_dir, ck.PENDING_FILES["ed_pub"]), os.path.join(key_dir, ck.KEY_FILES["ed_pub"]))

    with pytest.raises(ValueError):
        ck.load_verified_active_key_pair(key_dir, backend)

    resumed = ck.rotate_keys(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert resumed["exit_code"] == 0, resumed.get("error")
    assert resumed["resumed"] is True
    assert resumed["key_fingerprint"] == k2_fp

    ver = ck.verify_checkpoints(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        sidecar_path=sidecar,
        key_dir=key_dir,
        expect_key=k1_fp,
    )
    assert ver["exit_code"] == 0, ver.get("error")
    assert k2_fp in (ver.get("rotation_notice") or "")


def test_cross_runtime_node_and_python_interop(tmp_path: Path) -> None:
    if not ck.probe_backend()["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    node_bin = shutil.which("node")
    if not node_bin or not NODE_CLI.exists():
        pytest.skip("Node CLI unavailable")

    zn_home = tmp_path / "zn-home"
    zn_home.mkdir(mode=0o700)
    ledger = _make_ledger(zn_home, 2)
    env = {**os.environ, "ZN_HOME": str(zn_home), "ZN_STATS": "off"}

    # 1. Node generates keys and initial checkpoint + signed pack
    p_kg = subprocess.run([node_bin, str(NODE_CLI), "evidence", "keygen"], env=env, capture_output=True, text=True, check=False)
    assert p_kg.returncode == 0, p_kg.stderr
    pack_node = str(tmp_path / "pack-from-node")
    p_pk = subprocess.run([node_bin, str(NODE_CLI), "evidence", "pack", "--out", pack_node], env=env, capture_output=True, text=True, check=False)
    assert p_pk.returncode == 0, p_pk.stderr

    # 2. Python verifies Node's checkpoints AND Node's signed pack
    key_dir = str(zn_home / "keys")
    v_py = ck.verify_checkpoints(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, require_checkpoints=True)
    assert v_py["exit_code"] == 0, v_py.get("error")
    chk_py = evidence_pack.check_evidence_pack(pack_node, key_dir=key_dir, require_signature=True, default_zn_dir=str(zn_home))
    assert chk_py["ok"], chk_py["problems"]

    # 3. Python appends a record and signs the next checkpoint using Node-generated PKCS#8 keys, plus writes a Python-signed pack
    evidence.log_evidence({"agent": "py", "action": "tool_call", "verdict": "allow", "payload": "after-node"}, file_path=ledger)
    c_py = ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir)
    assert c_py["exit_code"] == 0, c_py.get("error")
    pack_py = str(tmp_path / "pack-from-py")
    pk_py = evidence_pack.write_evidence_pack(ledger, pack_py, generator="zn-gate-py test", key_dir=key_dir)
    assert pk_py["signature"]["signed"] is True

    # 4. Node verifies the mixed-runtime sidecar (2 checkpoints: Node + Python) AND Python's signed pack
    p_ver = subprocess.run([node_bin, str(NODE_CLI), "evidence", "--verify", "--require-checkpoints"], env=env, capture_output=True, text=True, check=False)
    assert p_ver.returncode == 0, p_ver.stderr
    assert "2 verified" in p_ver.stdout
    p_chk = subprocess.run([node_bin, str(NODE_CLI), "evidence", "pack", "--check", pack_py, "--require-signature"], env=env, capture_output=True, text=True, check=False)
    assert p_chk.returncode == 0, p_chk.stderr
    assert "SIGNED (trusted key" in p_chk.stdout


def test_hardening_non_lf_tail_tampered_earlier_sidecar_and_key_perms(tmp_path: Path) -> None:
    backend = ck.probe_backend()
    if not backend["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = _make_ledger(tmp_path, 3)
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)
    assert ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 0

    # 1. Valid JSON tail missing LF is classified as truncated_tail and refused by create_checkpoint
    orig = Path(sidecar).read_text(encoding="utf-8")
    Path(sidecar).write_text(orig.rstrip("\n"), encoding="utf-8")
    v_nolf = ck.verify_checkpoints(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, sidecar_path=sidecar, key_dir=key_dir)
    assert v_nolf["exit_code"] == 1 and v_nolf.get("truncated_tail") is True
    assert ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 1
    Path(sidecar).write_text(orig, encoding="utf-8")

    # 2. Tamper earlier sidecar line -> create_checkpoint refuses and does not append
    evidence.log_evidence({"agent": "py", "action": "tool_call", "verdict": "allow", "payload": "more"}, file_path=ledger)
    assert ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 0
    lines = Path(sidecar).read_text(encoding="utf-8").strip().split("\n")
    assert len(lines) == 2
    first = json.loads(lines[0])
    first["signatures"]["ed25519"] = _flip_first_bit_b64(first["signatures"]["ed25519"])
    Path(sidecar).write_text("\n".join([ck.canonical_json(first), lines[1]]) + "\n", encoding="utf-8")
    assert ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 1
    assert len(Path(sidecar).read_text(encoding="utf-8").strip().split("\n")) == 2
    Path(sidecar).write_text("\n".join(lines) + "\n", encoding="utf-8")

    # 3. Loosened private key or key directory permissions refused before signing (POSIX)
    if os.name != "nt":
        ed_priv = os.path.join(key_dir, ck.KEY_FILES["ed_priv"])
        os.chmod(ed_priv, 0o644)
        try:
            with pytest.raises(ValueError, match="overly permissive"):
                ck.load_verified_active_key_pair(key_dir, backend)
            assert ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 1
        finally:
            os.chmod(ed_priv, 0o600)
        os.chmod(key_dir, 0o755)
        try:
            with pytest.raises(ValueError, match="overly permissive"):
                ck.load_verified_active_key_pair(key_dir, backend)
        finally:
            os.chmod(key_dir, 0o700)


USER_SID = "S-1-5-21-1111-2222-3333-1001"
OTHER_SID = "S-1-5-21-1111-2222-3333-1002"
GOOD_SDDL = f"D:PAI(A;;FA;;;{USER_SID})(A;;FA;;;SY)(A;;FA;;;BA)"
PROGRAM_FILES_SDDL = (
    "D:PAI(A;;FA;;;S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464)(A;;FA;;;SY)(A;;FA;;;BA)"
    "(A;;0x1200a9;;;BU)(A;OICIIO;GA;;;CO)(A;;0x1200a9;;;S-1-15-2-1)"
)


@pytest.fixture
def win_hooks():
    yield ck._set_windows_acl_test_hooks
    ck._reset_windows_acl_test_hooks()


def test_windows_key_acl_owner_only_and_fail_closed(tmp_path: Path, win_hooks) -> None:
    v = ck.sddl_owner_only_violation
    assert v(GOOD_SDDL, USER_SID) is None
    assert v(f"O:{USER_SID}G:SYD:PAI(A;;FA;;;{USER_SID})(A;;FA;;;SY)", USER_SID) is None
    # Inherit-only entries do not apply to the object itself; deny entries never grant.
    assert v(f"D:AI(A;ID;FA;;;{USER_SID})(A;OICIIOID;GA;;;CO)(D;;FA;;;WD)", USER_SID) is None
    # A named other account, even read-only, is refused; so are shared groups.
    assert v(f"D:PAI(A;;FA;;;{USER_SID})(A;;FR;;;{OTHER_SID})", USER_SID) == OTHER_SID
    assert v(f"O:BAG:SYD:PAI(A;;FA;;;{USER_SID})(A;;FR;;;{OTHER_SID})", USER_SID) == OTHER_SID
    assert v(f"D:PAI(A;;FA;;;{USER_SID})(A;;0x1200a9;;;BU)", USER_SID) == "BU"
    assert v(f"D:PAI(A;;FA;;;{USER_SID})(A;;FR;;;WD)", USER_SID) == "WD"
    assert v(f"D:PAI(A;;FA;;;{USER_SID})(A;;FA;;;AU)", USER_SID) == "AU"
    for bad in ("D:NO_ACCESS_CONTROL", "O:BAG:SY", "D:PAI(A;;FA)"):
        with pytest.raises(ValueError):
            v(bad, USER_SID)

    key_file = tmp_path / "k.key"
    key_file.write_text("x", encoding="utf-8")
    os.chmod(key_file, 0o600)

    win_hooks(platform="nt", user_sid=lambda: USER_SID, read_sddl=lambda _p: GOOD_SDDL)
    ck.assert_owner_only_access(key_file)

    win_hooks(read_sddl=lambda _p: GOOD_SDDL + f"(A;;FR;;;{OTHER_SID})")
    with pytest.raises(ValueError, match=f"grants access to {OTHER_SID}"):
        ck.assert_owner_only_access(key_file)

    def icacls_fails(_p: str) -> str:
        raise subprocess.CalledProcessError(5, "icacls.exe")

    def icacls_times_out(_p: str) -> str:
        raise subprocess.TimeoutExpired("icacls.exe", 5)

    for reader in (icacls_fails, icacls_times_out):
        win_hooks(read_sddl=reader)
        with pytest.raises(ValueError, match="could not be checked"):
            ck.assert_owner_only_access(key_file)

    def whoami_fails() -> str:
        raise RuntimeError("whoami failed")

    win_hooks(read_sddl=lambda _p: GOOD_SDDL, user_sid=whoami_fails)
    with pytest.raises(ValueError, match="could not be checked"):
        ck.assert_owner_only_access(key_file)

    win_hooks(read_sddl=lambda _p: "garbage", user_sid=lambda: USER_SID)
    with pytest.raises(ValueError, match="could not be parsed"):
        ck.assert_owner_only_access(key_file)


def test_openssl_trust_planted_binary_never_verifies(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, win_hooks) -> None:
    w = ck.sddl_write_by_untrusted_principal
    assert w(PROGRAM_FILES_SDDL, is_dir=False) is None
    assert w(PROGRAM_FILES_SDDL, is_dir=True) is None
    assert w("D:PAI(A;;FA;;;SY)(A;;0x1301bf;;;BU)", is_dir=False) == "BU"
    assert w("D:PAI(A;;FA;;;SY)(A;;FA;;;S-1-5-21-1-2-3-1001)", is_dir=False) == "S-1-5-21-1-2-3-1001"
    assert w("D:PAI(A;;FA;;;SY)(A;;0x4;;;AU)", is_dir=True) is None  # create folders only
    assert w("D:PAI(A;;FA;;;SY)(A;;DT;;;AU)", is_dir=True) == "AU"
    assert w("D:PAI(A;;FA;;;SY)(A;;ZZ;;;BU)", is_dir=False) == "BU"  # unknown right = worst case
    win_hooks(platform="nt", read_sddl=lambda _p: PROGRAM_FILES_SDDL)
    assert ck.is_trusted_openssl_binary(r"C:\Tools\openssl.cmd") is False
    assert ck.is_trusted_openssl_binary(r"C:\Tools\openssl.bat") is False
    assert ck.is_trusted_openssl_binary("openssl.exe") is False
    ck._reset_windows_acl_test_hooks()

    if os.name == "nt":
        return  # POSIX ownership rules below
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(mode=0o700)
    fake = bin_dir / "openssl"
    # A fake verifier that claims ML-DSA-65 support and accepts every signature.
    fake.write_text("#!/bin/sh\necho ML-DSA-65\nexit 0\n", encoding="utf-8")
    os.chmod(fake, 0o755)
    assert ck.is_trusted_openssl_binary(str(fake)) is False
    assert ck.is_trusted_openssl_binary("openssl") is False

    monkeypatch.delenv("ZN_OPENSSL_BIN", raising=False)
    ck._reset_backend_cache()
    real_ok = ck.probe_backend()["available"]
    ledger = key_dir = sidecar = None
    if real_ok:
        ledger = _make_ledger(tmp_path, 2)
        key_dir = str(tmp_path / "keys")
        sidecar = str(tmp_path / ck.SIDECAR_NAME)
        kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
        assert kg["exit_code"] == 0, kg.get("error")
        cp = json.loads(Path(sidecar).read_text(encoding="utf-8").strip())
        cp["signatures"]["ml_dsa_65"] = _flip_first_bit_b64(cp["signatures"]["ml_dsa_65"])
        Path(sidecar).write_text(ck.canonical_json(cp) + "\n", encoding="utf-8")

    try:
        # 1. Planted earlier on PATH: never chosen.
        monkeypatch.setenv("PATH", str(bin_dir) + os.pathsep + os.environ.get("PATH", ""))
        ck._reset_backend_cache()
        assert ck.probe_backend().get("openssl") != str(fake)
        if real_ok:
            res = ck.verify_checkpoints(ledger_path=ledger, sidecar_path=sidecar, key_dir=key_dir, verify_ledger_fn=evidence.verify_evidence_ledger)
            assert res["exit_code"] != 0
        # 2. Named by ZN_OPENSSL_BIN: refused, so no verifier at all (exit 3), never a pass.
        monkeypatch.setenv("ZN_OPENSSL_BIN", str(fake))
        ck._reset_backend_cache()
        assert ck.probe_backend()["available"] is False
        if real_ok:
            res = ck.verify_checkpoints(ledger_path=ledger, sidecar_path=sidecar, key_dir=key_dir, verify_ledger_fn=evidence.verify_evidence_ledger)
            assert res["exit_code"] == 3
    finally:
        monkeypatch.undo()
        ck._reset_backend_cache()


def test_keygen_on_empty_ledger_signs_genesis_and_deleted_sidecar_is_detected(tmp_path: Path) -> None:
    if not ck.probe_backend()["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = str(tmp_path / "evidence.jsonl")
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)
    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 0
    assert kg["initial_checkpoint"]["record_count"] == 0
    assert kg["initial_checkpoint"]["tip_record_hash"] == ck.GENESIS_HASH
    assert "does not sign checkpoints automatically" in kg["note"]

    def verify() -> dict:
        return ck.verify_checkpoints(ledger_path=ledger, sidecar_path=sidecar, key_dir=key_dir, verify_ledger_fn=evidence.verify_evidence_ledger)

    # Untampered ledger with records but no checkpoint over them yet: --verify passes.
    assert verify()["exit_code"] == 0
    _make_ledger(tmp_path, 5)
    res = verify()
    assert res["exit_code"] == 0, res.get("error")
    assert res["latest_record_count"] == 0
    c = ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert c["exit_code"] == 0
    res = verify()
    assert res["exit_code"] == 0, res.get("error")
    assert (res["verified_count"], res["latest_record_count"]) == (2, 5)

    # Deleting the checkpoint file is still detected.
    os.unlink(sidecar)
    res = verify()
    assert res["exit_code"] == 1
    assert "no checkpoints exist" in res["error"]

    # A genesis line must be first, bind to the empty chain and carry no handoff.
    line = dict(kg["initial_checkpoint"])
    assert ck.parse_and_validate_checkpoint_line(ck.canonical_json(line))["ok"] is True
    for field, value in (("tip_record_hash", "1" * 64), ("prev_checkpoint_hash", "1" * 64), ("next_key_fingerprint", "2" * 64)):
        bad = dict(line, **{field: value})
        assert ck.parse_and_validate_checkpoint_line(ck.canonical_json(bad))["ok"] is False


def test_collect_ledger_state_never_falls_back_to_another_ledger(tmp_path: Path) -> None:
    ledger = _make_ledger(tmp_path, 2)
    calls: list[tuple] = []

    def raises_type_error(*args: object) -> dict:
        calls.append(args)
        raise TypeError("malformed record")

    with pytest.raises(TypeError, match="malformed record"):
        ck._collect_ledger_state(ledger, raises_type_error)
    assert calls == [(ledger,)]  # called once, with the given path only

    def default_ledger_only() -> dict:  # a verifier that cannot take the path
        return {"valid": True, "total": 0, "tip_record_hash": ck.GENESIS_HASH}

    with pytest.raises(TypeError):
        ck._collect_ledger_state(ledger, default_ledger_only)  # type: ignore[arg-type]
    with pytest.raises(TypeError):
        ck.verify_checkpoints(ledger_path=ledger, verify_ledger_fn=raises_type_error)


def test_windows_keygen_and_rotation_set_and_check_owner_only_acl(tmp_path: Path, win_hooks) -> None:
    if not ck.probe_backend()["available"]:  # caches the backend before the platform is mocked
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    good = f"D:PAI(A;OICI;FA;;;{USER_SID})"
    inherited_permissive = f"D:AI(A;ID;FA;;;{USER_SID})(A;OICIID;0x1200a9;;;BU)"
    verify_fn = evidence.verify_evidence_ledger

    def key_files(k: str) -> list[str]:
        return sorted(f for f in os.listdir(k) if f.endswith((".key", ".pub"))) if os.path.isdir(k) else []

    def paths(name: str, records: int = 0) -> tuple[str, str, str]:
        d = tmp_path / name
        d.mkdir()
        ledger = _make_ledger(d, records) if records else str(d / "evidence.jsonl")
        return ledger, str(d / "keys"), str(d / ck.SIDECAR_NAME)

    # 1. A permissive inherited ACL that icacls did not fix -> refused, nothing kept.
    ledger, key_dir, sidecar = paths("inherit")
    calls: list[tuple[str, str]] = []
    win_hooks(platform="nt", user_sid=lambda: USER_SID, set_dir_acl=lambda p, sid: calls.append((p, sid)), read_sddl=lambda _p: inherited_permissive)
    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=verify_fn, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 1
    assert "grants access to BU" in kg["error"]
    assert calls == [(key_dir, USER_SID)]
    assert key_files(key_dir) == []
    assert not os.path.exists(sidecar)
    ck._reset_windows_acl_test_hooks()

    # 2. icacls fails -> refused before any key is written.
    ledger, key_dir, sidecar = paths("icacls-fails")

    def icacls_fails(_p: str, _sid: str) -> None:
        raise subprocess.CalledProcessError(5, "icacls.exe")

    win_hooks(platform="nt", user_sid=lambda: USER_SID, set_dir_acl=icacls_fails, read_sddl=lambda _p: good)
    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=verify_fn, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 1
    assert "owner-only Windows ACL could not be set" in kg["error"]
    assert key_files(key_dir) == []
    ck._reset_windows_acl_test_hooks()

    # 3. Folder ACL fine but a private key file ends up readable by others -> every written file removed.
    ledger, key_dir, sidecar = paths("file-acl")
    win_hooks(
        platform="nt", user_sid=lambda: USER_SID, set_dir_acl=lambda _p, _s: None,
        read_sddl=lambda p: inherited_permissive if p.endswith(".key") else good,
    )
    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=verify_fn, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 1
    assert "private key with a Windows ACL that grants access to BU" in kg["error"]
    assert key_files(key_dir) == []
    ck._reset_windows_acl_test_hooks()

    # 4. icacls replaces the inherited ACL -> keys kept and the first checkpoint signed.
    ledger, key_dir, sidecar = paths("ok", records=2)
    applied = {"v": False}

    def set_acl(_p: str, _s: str) -> None:
        applied["v"] = True

    win_hooks(
        platform="nt", user_sid=lambda: USER_SID, set_dir_acl=set_acl,
        read_sddl=lambda p: good if applied["v"] and "pending-" not in p else inherited_permissive,
    )
    kg = ck.keygen(ledger_path=ledger, verify_ledger_fn=verify_fn, key_dir=key_dir, sidecar_path=sidecar)
    assert kg["exit_code"] == 0, kg.get("error")
    assert kg["initial_checkpoint"]["record_count"] == 2
    assert len(key_files(key_dir)) == 4

    # 5. Rotation: a new pending private key with a permissive ACL -> aborted, pending files removed,
    #    active keys and checkpoints untouched.
    with open(sidecar, encoding="utf-8") as f:
        sidecar_before = f.read()
    files_before = key_files(key_dir)
    rot = ck.rotate_keys(ledger_path=ledger, verify_ledger_fn=verify_fn, key_dir=key_dir, sidecar_path=sidecar)
    assert rot["exit_code"] == 1
    assert "Key rotation aborted" in rot["error"]
    assert key_files(key_dir) == files_before
    with open(sidecar, encoding="utf-8") as f:
        assert f.read() == sidecar_before


# ---------------- Invalid UTF-8 in the sidecar and anchor files ----------------


def test_read_sidecar_lines_flags_first_invalid_utf8_line_without_raising(tmp_path: Path) -> None:
    sidecar = tmp_path / ck.SIDECAR_NAME
    sidecar.write_bytes(b'{"ok":1}\n\xff\xfe{"bad":2}\n')
    data = ck.read_sidecar_lines(str(sidecar))
    assert data["invalid_utf8_line"] == 1
    assert data["invalid_utf8"] == "Checkpoint line 2: Invalid checkpoint JSON: invalid UTF-8 bytes (byte 0 of the line)"
    assert data["truncated_tail"] is False
    with pytest.raises(ValueError, match=r"^Corrupt checkpoint sidecar: Checkpoint line 2: Invalid checkpoint JSON"):
        ck._read_last_sidecar_record(str(sidecar))


def test_read_sidecar_lines_valid_utf8_has_no_invalid_marker(tmp_path: Path) -> None:
    sidecar = tmp_path / ck.SIDECAR_NAME
    sidecar.write_bytes('{"name":"caf\u00e9"}\n'.encode("utf-8"))
    data = ck.read_sidecar_lines(str(sidecar))
    assert data["invalid_utf8_line"] is None and data["invalid_utf8"] is None
    assert data["lines"] == ['{"name":"caf\u00e9"}']


def test_sidecar_invalid_utf8_on_later_line_reports_checkpoint_line(tmp_path: Path) -> None:
    if not ck.probe_backend()["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = _make_ledger(tmp_path, 3)
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)
    assert ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 0
    good = Path(sidecar).read_bytes()
    # A second line made of invalid UTF-8 bytes: the genesis line still verifies, then the bad line is refused.
    Path(sidecar).write_bytes(good + b"\xff\xfe\xfd\n")

    v = ck.verify_checkpoints(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, sidecar_path=sidecar, key_dir=key_dir)
    assert v["exit_code"] == 1
    assert v["error"] == "Checkpoint line 2: Invalid checkpoint JSON: invalid UTF-8 bytes (byte 0 of the line)"
    assert "codec" not in v["error"]

    # Writing a new checkpoint refuses the damaged sidecar and appends nothing.
    evidence.log_evidence({"agent": "py", "action": "tool_call", "verdict": "allow", "payload": "more"}, file_path=ledger)
    c = ck.create_checkpoint(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)
    assert c["exit_code"] == 1
    assert Path(sidecar).read_bytes() == good + b"\xff\xfe\xfd\n"


def test_sidecar_invalid_utf8_on_first_line_reports_checkpoint_line_one(tmp_path: Path) -> None:
    if not ck.probe_backend()["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = _make_ledger(tmp_path, 3)
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)
    assert ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 0
    Path(sidecar).write_bytes(b'{"\xc3("}\n')

    v = ck.verify_checkpoints(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, sidecar_path=sidecar, key_dir=key_dir)
    assert v["exit_code"] == 1
    assert v["error"].startswith("Checkpoint line 1: Invalid checkpoint JSON: invalid UTF-8 bytes (byte 2 of the line)")


def test_anchor_file_invalid_utf8_is_refused_as_invalid_anchor(tmp_path: Path) -> None:
    if not ck.probe_backend()["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    ledger = _make_ledger(tmp_path, 3)
    key_dir = str(tmp_path / "keys")
    sidecar = str(tmp_path / ck.SIDECAR_NAME)
    assert ck.keygen(ledger_path=ledger, verify_ledger_fn=evidence.verify_evidence_ledger, key_dir=key_dir, sidecar_path=sidecar)["exit_code"] == 0
    anchor_file = tmp_path / "anchor.jsonl"
    anchor_file.write_bytes(b'{"\xff":1}\n')

    v = ck.verify_checkpoints(
        ledger_path=ledger,
        verify_ledger_fn=evidence.verify_evidence_ledger,
        sidecar_path=sidecar,
        key_dir=key_dir,
        anchor=str(anchor_file),
    )
    assert v["exit_code"] == 1
    assert v["error"] == "Invalid anchor file: Invalid checkpoint JSON: invalid UTF-8 bytes (byte 2 of the file)"
    assert "codec" not in v["error"]
