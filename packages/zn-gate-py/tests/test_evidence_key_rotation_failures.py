"""Failure paths of evidence key rotation, the anchor parser and the keygen CLI exit codes.

Offline and fictitious: every test works in a temp dir with a ledger of made-up events and keys generated
here. One template (ledger, keys, one signed checkpoint) is built once per module and copied for each case,
because generating an ML-DSA key pair is slow under load.

For each failed rotation the cases assert the exact error and exit code, and that it fails closed: the old
key is still the active key and still verifies, no new key became active, and the archive of retired public
keys holds only what the step that ran puts there.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
from pathlib import Path
from typing import Any

import pytest

from zn_gate import cli, evidence, evidence_checkpoints as ck

VERIFY = evidence.verify_evidence_ledger


@pytest.fixture(autouse=True)
def _generous_openssl_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    # The 1 s production limit is too tight for ML-DSA key generation on a loaded machine.
    monkeypatch.setattr(ck, "OPENSSL_TIMEOUT_S", 60.0)


@pytest.fixture(scope="module")
def backend() -> dict[str, Any]:
    b = ck.probe_backend()
    if not b["available"]:
        pytest.skip("OpenSSL 3.5+ ML-DSA-65 unavailable")
    return b


@pytest.fixture(scope="module")
def template(tmp_path_factory: pytest.TempPathFactory, backend: dict[str, Any]) -> Path:
    """A ledger of 3 records, one key pair (K1) and the first checkpoint signed by K1."""
    old = ck.OPENSSL_TIMEOUT_S
    ck.OPENSSL_TIMEOUT_S = 60.0
    try:
        root = tmp_path_factory.mktemp("rotation-template")
        ledger = str(root / "evidence.jsonl")
        for i in range(3):
            evidence.log_evidence(
                {"agent": "example-agent", "action": "tool_call", "verdict": "allow", "payload": f"event-{i}"},
                file_path=ledger,
            )
        res = ck.keygen(ledger_path=ledger, verify_ledger_fn=VERIFY, key_dir=str(root / "keys"), sidecar_path=ck.default_sidecar_path(ledger))
        assert res["exit_code"] == 0, res
        return root
    finally:
        ck.OPENSSL_TIMEOUT_S = old


class Env:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.ledger = str(root / "evidence.jsonl")
        self.key_dir = str(root / "keys")
        self.sidecar = ck.default_sidecar_path(self.ledger)

    def rotate(self, **kw: Any) -> dict[str, Any]:
        return ck.rotate_keys(ledger_path=self.ledger, verify_ledger_fn=VERIFY, key_dir=self.key_dir, sidecar_path=self.sidecar, **kw)

    def verify(self, **kw: Any) -> dict[str, Any]:
        return ck.verify_checkpoints(ledger_path=self.ledger, verify_ledger_fn=VERIFY, key_dir=self.key_dir, sidecar_path=self.sidecar, **kw)

    def active_bytes(self) -> dict[str, bytes]:
        return {n: Path(self.key_dir, n).read_bytes() for n in ck.KEY_FILES.values()}

    def pending(self) -> list[str]:
        return sorted(n for n in ck.PENDING_FILES.values() if os.path.exists(os.path.join(self.key_dir, n)))

    def trusted(self) -> list[str]:
        d = Path(self.key_dir, "trusted")
        return sorted(p.name for p in d.iterdir()) if d.exists() else []

    def sidecar_bytes(self) -> bytes:
        return Path(self.sidecar).read_bytes()

    def active_pub(self) -> dict[str, Any]:
        return ck.load_pub_pair_from_files(os.path.join(self.key_dir, ck.KEY_FILES["ed_pub"]), os.path.join(self.key_dir, ck.KEY_FILES["mldsa_pub"]))

    def snapshot(self) -> dict[str, Any]:
        return {"sidecar": self.sidecar_bytes(), "keys": self.active_bytes(), "fp": self.active_pub()["key_fingerprint"]}

    def assert_unchanged(self, backend: dict[str, Any], before: dict[str, Any]) -> None:
        """Fail closed: nothing on disk moved, K1 is still active and valid, and the checkpoints still verify."""
        assert self.sidecar_bytes() == before["sidecar"]
        assert self.active_bytes() == before["keys"]
        assert self.pending() == []
        assert self.trusted() == []
        assert ck.load_verified_active_key_pair(self.key_dir, backend)["key_fingerprint"] == before["fp"]
        assert self.verify()["exit_code"] == 0


@pytest.fixture()
def env(template: Path, tmp_path: Path) -> Env:
    work = tmp_path / "work"
    shutil.copytree(template, work)
    return Env(work)


def _flip_first_bit_b64(b64: str) -> str:
    raw = bytearray(base64.b64decode(b64))
    raw[0] ^= 0x01
    return base64.b64encode(bytes(raw)).decode("ascii")


# ---------------- rotate_keys: refusals before anything is written ----------------


def test_rotation_refused_when_ledger_is_damaged(env: Env, backend: dict[str, Any]) -> None:
    before = env.snapshot()
    text = Path(env.ledger).read_text(encoding="utf-8")
    assert "event-1" in text
    Path(env.ledger).write_text(text.replace("event-1", "event-X"), encoding="utf-8")

    res = env.rotate()

    assert res["exit_code"] == 1
    assert res["error"].startswith("Cannot rotate keys while ledger is damaged: ")
    assert len(res["error"]) > len("Cannot rotate keys while ledger is damaged: ")
    assert env.sidecar_bytes() == before["sidecar"]
    assert env.active_bytes() == before["keys"]
    assert env.pending() == [] and env.trusted() == []


def test_rotation_refused_on_an_empty_ledger(env: Env, backend: dict[str, Any]) -> None:
    before = env.snapshot()
    Path(env.ledger).write_text("", encoding="utf-8")

    res = env.rotate()

    assert res == {"exit_code": 1, "error": "Cannot rotate keys on an empty ledger."}
    assert env.sidecar_bytes() == before["sidecar"]
    assert env.active_bytes() == before["keys"]
    assert env.pending() == [] and env.trusted() == []


def test_rotation_refused_on_a_missing_ledger(env: Env) -> None:
    os.unlink(env.ledger)
    assert env.rotate() == {"exit_code": 1, "error": "Cannot rotate keys on an empty ledger."}
    assert env.pending() == []


def test_rotation_without_a_key_directory(env: Env) -> None:
    shutil.rmtree(env.key_dir)
    sidecar_before = env.sidecar_bytes()

    res = env.rotate()

    assert res == {"exit_code": 1, "error": f'No checkpoint key directory at {env.key_dir}. Run "zn-gate evidence keygen" first.'}
    assert not os.path.exists(env.key_dir)
    assert env.sidecar_bytes() == sidecar_before


def test_rotation_without_a_signing_backend(env: Env, monkeypatch: pytest.MonkeyPatch, backend: dict[str, Any]) -> None:
    before = env.snapshot()
    monkeypatch.setattr(ck, "probe_backend", lambda: {"available": False})

    res = env.rotate()

    assert res == {"exit_code": 3, "error": "ML-DSA-65 signing is not available in this runtime. Key rotation aborted without modifying disk."}
    monkeypatch.undo()
    env.assert_unchanged(backend, before)


def test_rotation_refused_on_a_truncated_sidecar(env: Env) -> None:
    with open(env.sidecar, "ab") as fh:
        fh.write(b'{"algorithm":"ed25519+ml-dsa-65","key_fi')
    sidecar_before = env.sidecar_bytes()
    keys_before = env.active_bytes()

    res = env.rotate()

    assert res == {"exit_code": 1, "error": ck.sidecar_truncated_recovery_procedure(env.sidecar, env.key_dir)}
    assert "keygen --rotate" in res["error"]
    assert env.sidecar_bytes() == sidecar_before
    assert env.active_bytes() == keys_before
    assert env.pending() == [] and env.trusted() == []


def test_rotation_refused_on_a_corrupt_last_checkpoint_line(env: Env) -> None:
    with open(env.sidecar, "ab") as fh:
        fh.write(b"this is not a checkpoint\n")
    sidecar_before = env.sidecar_bytes()
    keys_before = env.active_bytes()

    res = env.rotate()

    assert res["exit_code"] == 1
    assert res["error"].startswith("Corrupt last checkpoint line: ")
    assert env.sidecar_bytes() == sidecar_before
    assert env.active_bytes() == keys_before
    assert env.pending() == [] and env.trusted() == []


def test_rotation_refused_when_the_handoff_has_no_new_keys(env: Env, backend: dict[str, Any]) -> None:
    stop = env.rotate(_stop_after_step=2)
    assert stop["stopped_after_step"] == 2
    new_fp = stop["pending_fingerprint"]
    for name in ck.PENDING_FILES.values():
        os.unlink(os.path.join(env.key_dir, name))
    sidecar_before = env.sidecar_bytes()
    keys_before = env.active_bytes()
    trusted_before = env.trusted()

    res = env.rotate()

    assert res == {
        "exit_code": 1,
        "error": f"Sidecar ends with handoff to {new_fp}, but matching pending/new keys were not found in {env.key_dir}.",
    }
    assert env.sidecar_bytes() == sidecar_before
    assert env.active_bytes() == keys_before
    assert env.trusted() == trusted_before
    assert env.pending() == []
    assert ck.load_verified_active_key_pair(env.key_dir, backend)["key_fingerprint"] != new_fp


def test_rotation_refused_when_the_pending_keys_do_not_match_the_handoff(env: Env, backend: dict[str, Any]) -> None:
    stop = env.rotate(_stop_after_step=2)
    other = ck.generate_hybrid_key_pair(backend)
    for name, content in (
        (ck.PENDING_FILES["ed_priv"], other["ed_priv_pem"]),
        (ck.PENDING_FILES["ed_pub"], other["ed_pub_pem"]),
        (ck.PENDING_FILES["mldsa_priv"], other["mldsa_priv_pem"]),
        (ck.PENDING_FILES["mldsa_pub"], other["mldsa_pub_pem"]),
    ):
        os.unlink(os.path.join(env.key_dir, name))
        ck.write_file_exclusive(os.path.join(env.key_dir, name), content, ck.FILE_MODE)
    keys_before = env.active_bytes()

    res = env.rotate()

    assert res["exit_code"] == 1
    assert res["error"].startswith(f"Sidecar ends with handoff to {stop['pending_fingerprint']}, but matching pending/new keys were not found")
    assert env.active_bytes() == keys_before
    assert env.pending() == sorted(ck.PENDING_FILES.values())  # untouched: not deleted, not installed


# ---------------- rotate_keys: failed pre-verification ----------------


def _tamper_last_signature(env: Env) -> None:
    lines = Path(env.sidecar).read_text(encoding="utf-8").split("\n")
    rec = json.loads(lines[-2])
    rec["signatures"]["ed25519"] = _flip_first_bit_b64(rec["signatures"]["ed25519"])
    lines[-2] = ck.canonical_json(rec)
    Path(env.sidecar).write_text("\n".join(lines), encoding="utf-8")


def _cut_ledger_below_checkpoint(env: Env) -> None:
    lines = Path(env.ledger).read_text(encoding="utf-8").split("\n")
    Path(env.ledger).write_text("\n".join(lines[:-2]) + "\n", encoding="utf-8")


@pytest.mark.parametrize("damage", [_tamper_last_signature, _cut_ledger_below_checkpoint], ids=["forged-signature", "ledger-shorter-than-checkpoint"])
def test_rotation_refused_when_existing_checkpoints_fail_verification(env: Env, backend: dict[str, Any], damage: Any) -> None:
    damage(env)
    before = env.snapshot()
    pre = env.verify()
    assert pre["exit_code"] != 0

    res = env.rotate()

    assert res["exit_code"] == pre["exit_code"]
    assert res["error"] == f"Cannot rotate keys: existing checkpoints failed verification ({pre['error']})."
    assert env.sidecar_bytes() == before["sidecar"]
    assert env.active_bytes() == before["keys"]
    assert env.pending() == [] and env.trusted() == []
    assert ck.load_verified_active_key_pair(env.key_dir, backend)["key_fingerprint"] == before["fp"]


def test_rotation_discards_stale_pending_keys_before_it_refuses(env: Env) -> None:
    """Stale pending files are removed first; the pre-verification that follows may then still refuse."""
    env.rotate(_stop_after_step=1)
    assert env.pending() == sorted(ck.PENDING_FILES.values())
    _tamper_last_signature(env)
    keys_before = env.active_bytes()

    res = env.rotate()

    assert res["exit_code"] != 0
    assert res["error"].startswith("Cannot rotate keys: existing checkpoints failed verification (")
    assert env.active_bytes() == keys_before
    assert env.pending() == []
    assert env.trusted() == []


# ---------------- rotate_keys: stopped between steps ----------------


def test_rotation_stopped_after_step_1_leaves_the_old_key_in_charge(env: Env, backend: dict[str, Any]) -> None:
    before = env.snapshot()

    stop = env.rotate(_stop_after_step=1)

    assert stop["exit_code"] == 0 and stop["stopped_after_step"] == 1
    assert stop["pending_fingerprint"] != before["fp"]
    assert env.pending() == sorted(ck.PENDING_FILES.values())
    assert env.sidecar_bytes() == before["sidecar"]  # no handoff yet
    assert env.active_bytes() == before["keys"]
    assert env.trusted() == []
    assert ck.load_verified_active_key_pair(env.key_dir, backend, allow_pending=True)["key_fingerprint"] == before["fp"]
    assert env.verify()["exit_code"] == 0
    # The pending files are not active: the strict loader refuses them, so nothing signs with the new key.
    with pytest.raises(ValueError, match="Incomplete key rotation"):
        ck.load_verified_active_key_pair(env.key_dir, backend)


def test_a_new_rotation_replaces_the_stale_pending_keys_of_step_1(env: Env, backend: dict[str, Any]) -> None:
    before = env.snapshot()
    stale_fp = env.rotate(_stop_after_step=1)["pending_fingerprint"]

    done = env.rotate()

    assert done["exit_code"] == 0 and done["resumed"] is False
    assert done["key_fingerprint"] not in (before["fp"], stale_fp)
    assert env.pending() == []
    assert env.active_pub()["key_fingerprint"] == done["key_fingerprint"]
    assert env.trusted() == [ck.key_id_from_fingerprint(before["fp"])]
    assert env.verify(expect_key=before["fp"])["exit_code"] == 0


def test_rotation_stopped_after_step_3_has_the_old_key_archived_and_still_active(env: Env, backend: dict[str, Any]) -> None:
    before = env.snapshot()
    old_pub = env.active_pub()

    stop = env.rotate(_stop_after_step=3)

    assert stop["stopped_after_step"] == 3
    new_fp = stop["pending_fingerprint"]
    assert env.active_bytes() == before["keys"]
    assert env.pending() == sorted(ck.PENDING_FILES.values())
    assert env.trusted() == [old_pub["key_id"]]
    archive = Path(env.key_dir, "trusted", old_pub["key_id"])
    assert sorted(p.name for p in archive.iterdir()) == ["ed25519.pub", "mldsa65.pub"]
    assert (archive / "ed25519.pub").read_text() == old_pub["ed_pub_pem"]
    assert (archive / "mldsa65.pub").read_text() == old_pub["mldsa_pub_pem"]
    # The handoff names the new key, and the old key still verifies every checkpoint it signed.
    last = json.loads(Path(env.sidecar).read_text().splitlines()[-1])
    assert last["next_key_fingerprint"] == new_fp and last["key_fingerprint"] == before["fp"]
    assert ck.load_verified_active_key_pair(env.key_dir, backend, allow_pending=True)["key_fingerprint"] == before["fp"]
    assert env.verify()["exit_code"] == 0
    # No new checkpoint is signed in this state, by either key.
    refused = ck.create_checkpoint(ledger_path=env.ledger, verify_ledger_fn=VERIFY, key_dir=env.key_dir, sidecar_path=env.sidecar)
    assert refused["exit_code"] == 1 and "incomplete key rotation" in refused["error"].lower()

    done = env.rotate()

    assert done["exit_code"] == 0 and done["resumed"] is True
    assert done["key_fingerprint"] == new_fp
    assert env.pending() == []
    assert env.trusted() == [old_pub["key_id"]]
    assert (archive / "ed25519.pub").read_text() == old_pub["ed_pub_pem"]
    assert env.verify(expect_key=before["fp"])["exit_code"] == 0


def test_rotation_stopped_after_step_4_is_finished_by_the_next_run(env: Env, backend: dict[str, Any]) -> None:
    before = env.snapshot()
    stop = env.rotate(_stop_after_step=4)
    assert stop["stopped_after_step"] == 4
    assert stop["key_fingerprint"] != before["fp"]
    assert env.pending() == []
    assert env.active_pub()["key_fingerprint"] == stop["key_fingerprint"]

    done = env.rotate()

    assert done["exit_code"] == 0
    assert done["key_fingerprint"] == stop["key_fingerprint"]
    assert env.verify(expect_key=before["fp"])["exit_code"] == 0


def test_full_rotation_then_a_second_one_keeps_every_retired_key(env: Env, backend: dict[str, Any]) -> None:
    first_fp = env.snapshot()["fp"]
    second = env.rotate()
    third = env.rotate()

    assert second["exit_code"] == 0 and third["exit_code"] == 0
    assert env.trusted() == sorted(ck.key_id_from_fingerprint(f) for f in (first_fp, second["key_fingerprint"]))
    assert env.active_pub()["key_fingerprint"] == third["key_fingerprint"]
    assert env.verify(expect_key=first_fp)["exit_code"] == 0


# ---------------- rotate_keys: new key cannot be written ----------------


def test_rotation_aborts_cleanly_when_a_new_key_file_cannot_be_written(env: Env, backend: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    before = env.snapshot()
    real = ck.write_file_exclusive
    calls = {"n": 0}

    def flaky(path: Any, content: Any, mode: int = ck.FILE_MODE) -> None:
        if os.path.basename(str(path)).startswith("pending-"):
            calls["n"] += 1
        if calls["n"] == 3:
            raise OSError(28, "No space left on device")
        real(path, content, mode)

    monkeypatch.setattr(ck, "write_file_exclusive", flaky)

    res = env.rotate()

    monkeypatch.undo()
    assert res["exit_code"] == 1
    assert res["error"].startswith("Key rotation aborted before any change to the checkpoints: ")
    assert "No space left on device" in res["error"]
    assert calls["n"] == 3
    env.assert_unchanged(backend, before)  # the two files already written were removed again


def test_rotation_aborts_cleanly_when_a_new_private_key_is_not_owner_only(env: Env, backend: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    before = env.snapshot()

    real = ck.assert_owner_only_access

    def refuse(target: Any, *, is_dir: bool = False) -> None:
        if not os.path.basename(str(target)).startswith("pending-"):
            real(target, is_dir=is_dir)
            return
        raise ValueError(f"{target} is readable by other accounts")

    monkeypatch.setattr(ck, "assert_owner_only_access", refuse)

    res = env.rotate()

    monkeypatch.undo()
    assert res["exit_code"] == 1
    assert res["error"].startswith("Key rotation aborted before any change to the checkpoints: ")
    assert "is readable by other accounts" in res["error"]
    env.assert_unchanged(backend, before)


# ---------------- _archive_pub_pair ----------------


def _pub_pair(backend: dict[str, Any]) -> dict[str, Any]:
    kp = ck.generate_hybrid_key_pair(backend)
    return {
        "key_id": ck.key_id_from_fingerprint(kp["key_fingerprint"]),
        "ed_pub_pem": kp["ed_pub_pem"],
        "mldsa_pub_pem": kp["mldsa_pub_pem"],
    }


@pytest.fixture(scope="module")
def pub_pair(backend: dict[str, Any]) -> dict[str, Any]:
    old = ck.OPENSSL_TIMEOUT_S
    ck.OPENSSL_TIMEOUT_S = 60.0
    try:
        return _pub_pair(backend)
    finally:
        ck.OPENSSL_TIMEOUT_S = old


def test_archive_pub_pair_writes_both_files_with_private_modes(tmp_path: Path, pub_pair: dict[str, Any]) -> None:
    key_dir = tmp_path / "keys"
    key_dir.mkdir()

    ck._archive_pub_pair(str(key_dir), pub_pair)

    target = key_dir / "trusted" / pub_pair["key_id"]
    assert (target / "ed25519.pub").read_text() == pub_pair["ed_pub_pem"]
    assert (target / "mldsa65.pub").read_text() == pub_pair["mldsa_pub_pem"]
    if os.name != "nt":
        assert (key_dir / "trusted").stat().st_mode & 0o777 == ck.DIR_MODE
        assert target.stat().st_mode & 0o777 == ck.DIR_MODE
        assert (target / "ed25519.pub").stat().st_mode & 0o777 == ck.FILE_MODE
        assert (target / "mldsa65.pub").stat().st_mode & 0o777 == ck.FILE_MODE


def test_archive_pub_pair_twice_changes_nothing(tmp_path: Path, pub_pair: dict[str, Any]) -> None:
    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    ck._archive_pub_pair(str(key_dir), pub_pair)
    target = key_dir / "trusted" / pub_pair["key_id"]
    inodes = {p.name: p.stat().st_ino for p in target.iterdir()}

    ck._archive_pub_pair(str(key_dir), pub_pair)

    assert {p.name: p.stat().st_ino for p in target.iterdir()} == inodes
    assert (target / "ed25519.pub").read_text() == pub_pair["ed_pub_pem"]


def test_archive_pub_pair_completes_a_half_written_archive_and_keeps_what_exists(tmp_path: Path, pub_pair: dict[str, Any]) -> None:
    key_dir = tmp_path / "keys"
    target = key_dir / "trusted" / pub_pair["key_id"]
    target.mkdir(parents=True)
    (target / "ed25519.pub").write_text("kept as it was\n")

    ck._archive_pub_pair(str(key_dir), pub_pair)

    assert (target / "ed25519.pub").read_text() == "kept as it was\n"
    assert (target / "mldsa65.pub").read_text() == pub_pair["mldsa_pub_pem"]


def test_archive_pub_pair_refuses_a_trusted_path_that_is_a_file(tmp_path: Path, pub_pair: dict[str, Any]) -> None:
    key_dir = tmp_path / "keys"
    key_dir.mkdir()
    (key_dir / "trusted").write_text("not a directory")

    with pytest.raises(ValueError, match="Refused non-directory or symlink"):
        ck._archive_pub_pair(str(key_dir), pub_pair)

    assert (key_dir / "trusted").read_text() == "not a directory"


# ---------------- _parse_anchor_spec ----------------

HASH = "ab" * 32


@pytest.mark.parametrize("spec", ["", None, 5, b"x"], ids=["empty", "none", "int", "bytes"])
def test_anchor_spec_empty_or_not_text(spec: Any) -> None:
    assert ck._parse_anchor_spec(spec) == {"ok": False, "error": "Empty --anchor value"}


def test_anchor_spec_inline() -> None:
    assert ck._parse_anchor_spec(f"{HASH}:7") == {"ok": True, "kind": "inline", "hash": HASH, "count": 7}
    assert ck._parse_anchor_spec(f"{HASH}:{ck.MAX_SAFE_INT}")["count"] == ck.MAX_SAFE_INT


def test_anchor_spec_count_above_the_safe_integer_is_out_of_range() -> None:
    assert ck._parse_anchor_spec(f"{HASH}:{ck.MAX_SAFE_INT + 1}") == {"ok": False, "error": "Anchor record_count out of range"}


@pytest.mark.parametrize(
    "spec",
    [f"{HASH}:0", f"{HASH}:01", f"{HASH}:-1", f"{HASH}:", f"{HASH.upper()}:3", f"{HASH[:-1]}:3", f"{HASH}x:3", f"{HASH}:3 ", "no-such-file.jsonl"],
    ids=["zero", "leading-zero", "negative", "no-count", "uppercase", "short-hash", "long-hash", "trailing-space", "missing-file"],
)
def test_anchor_spec_malformed_is_refused_with_the_value_quoted(spec: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    res = ck._parse_anchor_spec(spec)
    assert res == {"ok": False, "error": f'Invalid --anchor "{spec}": must be a readable checkpoint file or <64-hex>:<record_count>'}


def test_anchor_spec_regular_file(tmp_path: Path) -> None:
    f = tmp_path / "anchor.jsonl"
    f.write_text("{}\n")
    assert ck._parse_anchor_spec(str(f)) == {"ok": True, "kind": "file", "file_path": str(f)}


def test_anchor_spec_directory_is_refused(tmp_path: Path) -> None:
    res = ck._parse_anchor_spec(str(tmp_path))
    assert res == {"ok": False, "error": f"Refused non-regular file: {tmp_path}"}


@pytest.mark.skipif(os.name == "nt", reason="symlinks need privileges on Windows")
def test_anchor_spec_symlink_is_refused(tmp_path: Path) -> None:
    real = tmp_path / "real.jsonl"
    real.write_text("{}\n")
    link = tmp_path / "link.jsonl"
    link.symlink_to(real)
    assert ck._parse_anchor_spec(str(link)) == {"ok": False, "error": f"Refused symlink: {link}"}


def test_verify_checkpoints_maps_a_bad_anchor_to_exit_2_before_touching_anything(env: Env) -> None:
    for spec, message in (("nope", 'Invalid --anchor "nope"'), (f"{HASH}:{ck.MAX_SAFE_INT + 1}", "Anchor record_count out of range")):
        res = env.verify(anchor=spec)
        assert res["exit_code"] == 2
        assert res["error"].startswith(message)


# ---------------- cmd_evidence: exit codes for keygen and keygen --rotate ----------------


@pytest.fixture()
def cli_env(env: Env, monkeypatch: pytest.MonkeyPatch) -> Env:
    monkeypatch.setattr(cli, "EVIDENCE_FILE", env.ledger)
    return env


def _rotate_cli(env: Env) -> int:
    return cli.cmd_evidence(argparse.Namespace(pack_action="keygen", rotate=True, key_dir=env.key_dir, check=None))


def test_cli_rotate_success_prints_the_new_fingerprint(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    old_fp = cli_env.snapshot()["fp"]

    code = _rotate_cli(cli_env)

    out = capsys.readouterr()
    new_fp = cli_env.active_pub()["key_fingerprint"]
    assert code == 0
    assert new_fp != old_fp
    assert f"  New Key Fingerprint : {new_fp}" in out.out
    assert out.err == ""


def test_cli_rotate_on_a_damaged_ledger_exits_1(cli_env: Env, capsys: pytest.CaptureFixture[str], backend: dict[str, Any]) -> None:
    before = cli_env.snapshot()
    Path(cli_env.ledger).write_text(Path(cli_env.ledger).read_text().replace("event-1", "event-X"), encoding="utf-8")

    assert _rotate_cli(cli_env) == 1

    out = capsys.readouterr()
    assert out.out == ""
    assert out.err.startswith("zn-gate: Cannot rotate keys while ledger is damaged: ")
    assert cli_env.active_bytes() == before["keys"] and cli_env.pending() == [] and cli_env.trusted() == []


def test_cli_rotate_on_an_empty_ledger_exits_1(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    Path(cli_env.ledger).write_text("", encoding="utf-8")
    assert _rotate_cli(cli_env) == 1
    assert capsys.readouterr().err == "zn-gate: Cannot rotate keys on an empty ledger.\n"


def test_cli_rotate_without_keys_exits_1(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    shutil.rmtree(cli_env.key_dir)
    assert _rotate_cli(cli_env) == 1
    assert capsys.readouterr().err == f'zn-gate: No checkpoint key directory at {cli_env.key_dir}. Run "zn-gate evidence keygen" first.\n'


def test_cli_rotate_on_a_truncated_sidecar_exits_1_with_the_recovery_steps(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    with open(cli_env.sidecar, "ab") as fh:
        fh.write(b'{"algorithm"')
    assert _rotate_cli(cli_env) == 1
    err = capsys.readouterr().err
    assert err == f"zn-gate: {ck.sidecar_truncated_recovery_procedure(cli_env.sidecar, cli_env.key_dir)}\n"
    assert cli_env.pending() == []


def test_cli_rotate_with_failed_pre_verification_passes_the_exit_code_through(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    _tamper_last_signature(cli_env)
    expected = cli_env.verify()["exit_code"]
    keys_before = cli_env.active_bytes()

    code = _rotate_cli(cli_env)

    assert code == expected and code != 0
    assert capsys.readouterr().err.startswith("zn-gate: Cannot rotate keys: existing checkpoints failed verification (")
    assert cli_env.active_bytes() == keys_before and cli_env.pending() == [] and cli_env.trusted() == []


def test_cli_rotate_without_a_backend_exits_3(cli_env: Env, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ck, "probe_backend", lambda: {"available": False})
    assert _rotate_cli(cli_env) == 3
    assert capsys.readouterr().err.startswith("zn-gate: ML-DSA-65 signing is not available in this runtime.")


def test_cli_keygen_when_keys_exist_exits_1_and_points_to_rotate(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    keys_before = cli_env.active_bytes()
    code = cli.cmd_evidence(argparse.Namespace(pack_action="keygen", rotate=False, key_dir=cli_env.key_dir, check=None))
    assert code == 1
    assert capsys.readouterr().err == f'zn-gate: Checkpoint keys already exist in {cli_env.key_dir}. Use "zn-gate evidence keygen --rotate" to rotate keys.\n'
    assert cli_env.active_bytes() == keys_before


def test_cli_keygen_that_cannot_write_exits_1_and_keeps_no_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], backend: dict[str, Any]) -> None:
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(tmp_path / "evidence.jsonl"))
    key_dir = tmp_path / "keys"

    def full_disk(path: Any, content: Any, mode: int = ck.FILE_MODE) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(ck, "write_file_exclusive", full_disk)

    code = cli.cmd_evidence(argparse.Namespace(pack_action="keygen", rotate=False, key_dir=str(key_dir), check=None))

    assert code == 1
    err = capsys.readouterr().err
    assert err.startswith("zn-gate: ") and err.endswith(". No keys were kept.\n")
    assert "No space left on device" in err
    assert not ck.has_any_active_key_file(str(key_dir))
    assert not (tmp_path / ck.SIDECAR_NAME).exists()


def test_cli_keygen_without_a_backend_exits_3(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(cli, "EVIDENCE_FILE", str(tmp_path / "evidence.jsonl"))
    monkeypatch.setattr(ck, "probe_backend", lambda: {"available": False})
    code = cli.cmd_evidence(argparse.Namespace(pack_action="keygen", rotate=False, key_dir=str(tmp_path / "keys"), check=None))
    assert code == 3
    assert "No files were modified." in capsys.readouterr().err
    assert not (tmp_path / "keys").exists()


def test_cli_verify_with_a_bad_anchor_exits_2(cli_env: Env, capsys: pytest.CaptureFixture[str]) -> None:
    code = cli.cmd_evidence(argparse.Namespace(pack_action=None, check=None, verify=True, key_dir=cli_env.key_dir, anchor="nope", expect_key=None, require_checkpoints=False))
    assert code == 2
    assert capsys.readouterr().err == 'zn-gate: Invalid --anchor "nope": must be a readable checkpoint file or <64-hex>:<record_count>\n'
