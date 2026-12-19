"""Every refusal of the evidence checkpoint validators and of the pack signature check.

Offline: the validators need no signing backend, so the records here are built from fictitious key
bytes and random signature bytes (the validators check shape, not signatures). The cases that need a
real signature generate a fresh key pair in a temp dir. One case per refusal, each asserting the exact
error and that the answer carries nothing a caller could use as an accepted record.
"""

from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
from typing import Any, Callable

import pytest

from zn_gate import evidence_checkpoints as ck

from .test_evidence_pack_signature_roundtrip import PACK_CONTENT, TIP_HASH, _backend, _sign_pack

Mutator = Callable[[dict[str, Any]], None]

ED_DER = b"\x01" * ck.ED25519_SPKI_LEN
ML_DER = b"\x02" * ck.MLDSA65_SPKI_LEN
ED_PEM = ck.encode_canonical_pem("PUBLIC KEY", ED_DER)
ML_PEM = ck.encode_canonical_pem("PUBLIC KEY", ML_DER)
FP = ck.compute_key_fingerprint(ED_DER, ML_DER)
OTHER_FP = "c" * 64
SIG_ED = base64.b64encode(b"\x03" * ck.ED25519_SIG_LEN).decode("ascii")
SIG_ML = base64.b64encode(b"\x04" * ck.MLDSA65_SIG_LEN).decode("ascii")
SHORT_SIG = base64.b64encode(b"\x03" * (ck.ED25519_SIG_LEN - 1)).decode("ascii")
MANIFEST_SHA = hashlib.sha256(PACK_CONTENT).hexdigest()
GENESIS = ck.GENESIS_HASH
NOT_HEX = "A" * 64  # right length, uppercase


def _non_canonical(b64: str) -> str:
    """The same bytes with a different last data character: the unused trailing bits are not zero."""
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    idx = b64.index("=") - 1
    out = b64[:idx] + alphabet[(alphabet.index(b64[idx]) + 1) % 64] + b64[idx + 1 :]
    assert base64.b64decode(out) == base64.b64decode(b64)
    return out


def _set(**changes: Any) -> Mutator:
    def apply(rec: dict[str, Any]) -> None:
        rec.update(changes)

    return apply


def _drop(key: str) -> Mutator:
    def apply(rec: dict[str, Any]) -> None:
        del rec[key]

    return apply


def _sigs(**changes: Any) -> Mutator:
    def apply(rec: dict[str, Any]) -> None:
        rec["signatures"] = {**rec["signatures"], **changes}

    return apply


def _dump(rec: dict[str, Any]) -> str:
    """Canonical when every value is canonical; a plain compact dump otherwise (the case is refused earlier)."""
    try:
        return ck.canonical_json(rec)
    except ValueError:
        return json.dumps(rec, separators=(",", ":"), sort_keys=True)


# ---------------- checkpoint line ----------------


def _checkpoint() -> dict[str, Any]:
    rec: dict[str, Any] = {
        "algorithm": ck.ALGORITHM,
        "key_fingerprint": FP,
        "key_id": ck.key_id_from_fingerprint(FP),
        "kind": "ledger-checkpoint",
        "next_key_fingerprint": None,
        "prev_checkpoint_hash": GENESIS,
        "record_count": 5,
        "timestamp_utc": "2026-12-10T07:00:00Z",
        "tip_record_hash": "a" * 64,
        "version": 1,
        "signatures": {"ed25519": SIG_ED, "ml_dsa_65": SIG_ML},
    }
    _rehash(rec)
    return rec


def _rehash(rec: dict[str, Any]) -> None:
    """Make checkpoint_hash match the body, so a case reaches the check it is about."""
    try:
        body = {k: rec[k] for k in ck.CHECKPOINT_BODY_KEYS}
        rec["checkpoint_hash"] = hashlib.sha256(ck.checkpoint_signing_input(body)).hexdigest()
    except (KeyError, ValueError):
        pass


def _checkpoint_line(mutate: Mutator | None = None, *, rehash: bool = True) -> str:
    rec = _checkpoint()
    before = rec["checkpoint_hash"]
    if mutate is not None:
        mutate(rec)
    if rehash and rec.get("checkpoint_hash") == before:
        _rehash(rec)
    return _dump(rec)


def _assert_refused(result: dict[str, Any], error: str) -> None:
    assert result == {"ok": False, "error": error}


def test_the_base_checkpoint_line_is_accepted() -> None:
    res = ck.parse_and_validate_checkpoint_line(_checkpoint_line())
    assert res["ok"] is True, res.get("error")
    genesis = _checkpoint_line(_set(record_count=0, tip_record_hash=GENESIS, prev_checkpoint_hash=GENESIS))
    assert ck.parse_and_validate_checkpoint_line(genesis)["ok"] is True


CHECKPOINT_REFUSALS: list[tuple[str, Mutator, str]] = [
    ("version-two", _set(version=2), "Unsupported checkpoint version"),
    ("version-bool", _set(version=True), "Unsupported checkpoint version"),
    ("version-string", _set(version="1"), "Unsupported checkpoint version"),
    ("kind", _set(kind="evidence-pack-checkpoint"), "Invalid checkpoint kind"),
    ("algorithm", _set(algorithm="ed25519"), "Unsupported algorithm: ed25519"),
    ("key-fingerprint-uppercase", _set(key_fingerprint=NOT_HEX), "Invalid key_fingerprint"),
    ("key-fingerprint-not-a-string", _set(key_fingerprint=12), "Invalid key_fingerprint"),
    ("key-id-mismatch", _set(key_id="znck_" + "0" * 32), "key_id does not match key_fingerprint"),
    ("next-key-malformed", _set(next_key_fingerprint="abc"), "Invalid next_key_fingerprint"),
    ("next-key-not-a-string", _set(next_key_fingerprint=7), "Invalid next_key_fingerprint"),
    ("next-key-same-as-current", _set(next_key_fingerprint=FP), "Invalid next_key_fingerprint"),
    ("prev-hash-malformed", _set(prev_checkpoint_hash=NOT_HEX), "Invalid prev_checkpoint_hash"),
    ("prev-hash-null", _set(prev_checkpoint_hash=None), "Invalid prev_checkpoint_hash"),
    ("record-count-negative", _set(record_count=-1), "Invalid record_count"),
    ("record-count-over-2-53", _set(record_count=ck.MAX_SAFE_INT + 1), "Invalid record_count"),
    ("record-count-string", _set(record_count="5"), "Invalid record_count"),
    ("record-count-bool", _set(record_count=True), "Invalid record_count"),
    ("timestamp-impossible-date", _set(timestamp_utc="2026-02-30T00:00:00Z"), "Invalid timestamp_utc"),
    ("timestamp-not-a-string", _set(timestamp_utc=20261210), "Invalid timestamp_utc"),
    ("tip-hash-malformed", _set(tip_record_hash="abc"), "Invalid tip_record_hash"),
    (
        "genesis-with-a-tip",
        _set(record_count=0, prev_checkpoint_hash=GENESIS),
        "Invalid genesis checkpoint (record_count 0)",
    ),
    (
        "genesis-with-a-previous-checkpoint",
        _set(record_count=0, tip_record_hash=GENESIS, prev_checkpoint_hash="e" * 64),
        "Invalid genesis checkpoint (record_count 0)",
    ),
    (
        "genesis-with-a-key-handoff",
        _set(record_count=0, tip_record_hash=GENESIS, prev_checkpoint_hash=GENESIS, next_key_fingerprint=OTHER_FP),
        "Invalid genesis checkpoint (record_count 0)",
    ),
    ("checkpoint-hash-malformed", _set(checkpoint_hash="abc"), "Invalid checkpoint_hash"),
    ("signatures-not-an-object", _set(signatures="sig"), "Invalid signatures object"),
    ("signatures-missing-ml-dsa", lambda r: r["signatures"].pop("ml_dsa_65"), "Invalid signatures object"),
    (
        "signatures-extra-field",
        lambda r: r["signatures"].update(rsa=SIG_ED),
        "Invalid signatures object",
    ),
    (
        "ed25519-signature-wrong-length",
        _sigs(ed25519=SHORT_SIG),
        "Invalid or non-canonical Ed25519 signature base64",
    ),
    (
        "ed25519-signature-not-base64",
        _sigs(ed25519="not base64!"),
        "Invalid or non-canonical Ed25519 signature base64",
    ),
    (
        "ml-dsa-signature-wrong-length",
        _sigs(ml_dsa_65=SIG_ED),
        "Invalid or non-canonical ML-DSA-65 signature base64",
    ),
    (
        "ml-dsa-signature-not-a-string",
        _sigs(ml_dsa_65=None),
        "Invalid or non-canonical ML-DSA-65 signature base64",
    ),
]


@pytest.mark.parametrize(("mutate", "error"), [(m, e) for _id, m, e in CHECKPOINT_REFUSALS], ids=[c[0] for c in CHECKPOINT_REFUSALS])
def test_checkpoint_line_refusals(mutate: Mutator, error: str) -> None:
    _assert_refused(ck.parse_and_validate_checkpoint_line(_checkpoint_line(mutate)), error)


def test_checkpoint_line_that_is_not_json_is_refused() -> None:
    res = ck.parse_and_validate_checkpoint_line("{not json")
    assert res["ok"] is False
    assert set(res) == {"ok", "error"}
    assert res["error"].startswith("Invalid checkpoint JSON: ")


@pytest.mark.parametrize("line", ["[]", "null", '"text"', "{}"], ids=["array", "null", "string", "empty-object"])
def test_checkpoint_line_without_the_exact_keys_is_refused(line: str) -> None:
    _assert_refused(ck.parse_and_validate_checkpoint_line(line), "Checkpoint has unexpected or missing top-level keys")


@pytest.mark.parametrize(
    "mutate",
    [_drop("kind"), _drop("checkpoint_hash"), _drop("signatures"), _set(extra=1)],
    ids=["missing-kind", "missing-hash", "missing-signatures", "unknown-key"],
)
def test_checkpoint_line_with_missing_or_unknown_keys_is_refused(mutate: Mutator) -> None:
    line = _checkpoint_line(mutate)
    _assert_refused(ck.parse_and_validate_checkpoint_line(line), "Checkpoint has unexpected or missing top-level keys")


def test_checkpoint_line_that_is_valid_json_but_not_canonical_is_refused() -> None:
    rec = _checkpoint()
    for line in (json.dumps(rec, sort_keys=True), json.dumps(rec), ck.canonical_json(rec) + " ", " " + ck.canonical_json(rec)):
        assert line != ck.canonical_json(rec)
        _assert_refused(
            ck.parse_and_validate_checkpoint_line(line),
            "Checkpoint line is not byte-for-byte canonical JSON",
        )


def test_checkpoint_line_whose_hash_does_not_match_its_body_is_refused() -> None:
    rec = _checkpoint()
    rec["checkpoint_hash"] = "d" * 64
    _assert_refused(
        ck.parse_and_validate_checkpoint_line(ck.canonical_json(rec)),
        "checkpoint_hash does not match signing_input SHA-256",
    )
    # A body field changed after the hash was computed is the same refusal.
    rec = _checkpoint()
    rec["record_count"] = 6
    _assert_refused(
        ck.parse_and_validate_checkpoint_line(ck.canonical_json(rec)),
        "checkpoint_hash does not match signing_input SHA-256",
    )


def test_checkpoint_canonical_serialization_error_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Defensive: every field is checked before this point, so no real line makes canonical_json raise."""
    line = _checkpoint_line()

    def boom(_value: Any) -> str:
        raise ValueError("boom")

    monkeypatch.setattr(ck, "canonical_json", boom)
    _assert_refused(ck.parse_and_validate_checkpoint_line(line), "Canonical serialization error: boom")


# ---------------- pack signature ----------------


def _pack_record() -> dict[str, Any]:
    return {
        "algorithm": ck.ALGORITHM,
        "chain_records": 1,
        "chain_tip_record_hash": TIP_HASH,
        "key_fingerprint": FP,
        "key_id": ck.key_id_from_fingerprint(FP),
        "kind": "evidence-pack-checkpoint",
        "manifest_sha256": MANIFEST_SHA,
        "public_keys": {"ed25519_spki_pem": ED_PEM, "ml_dsa_65_spki_pem": ML_PEM},
        "signed_at_utc": "2026-12-10T07:00:00Z",
        "signatures": {"ed25519": SIG_ED, "ml_dsa_65": SIG_ML},
        "version": 1,
    }


def _pack_text(mutate: Mutator | None = None) -> str:
    rec = _pack_record()
    if mutate is not None:
        mutate(rec)
    return _dump(rec) + "\n"


def _keys(**changes: Any) -> Mutator:
    def apply(rec: dict[str, Any]) -> None:
        rec["public_keys"] = {**rec["public_keys"], **changes}

    return apply


def test_the_base_pack_signature_is_accepted() -> None:
    assert ck.parse_and_validate_pack_sig(_pack_text())["ok"] is True
    no_newline = _pack_text()[:-1]
    assert ck.parse_and_validate_pack_sig(no_newline)["ok"] is True
    empty_chain = _pack_text(_set(chain_records=0, chain_tip_record_hash=None))
    assert ck.parse_and_validate_pack_sig(empty_chain)["ok"] is True


PACK_REFUSALS: list[tuple[str, Mutator, str]] = [
    ("version-two", _set(version=2), "Unsupported pack signature version"),
    ("version-bool", _set(version=True), "Unsupported pack signature version"),
    ("kind", _set(kind="ledger-checkpoint"), "Invalid pack signature kind"),
    ("algorithm", _set(algorithm="ml-dsa-65"), "Unsupported algorithm: ml-dsa-65"),
    ("chain-records-negative", _set(chain_records=-1), "Invalid chain_records"),
    ("chain-records-over-2-53", _set(chain_records=ck.MAX_SAFE_INT + 1), "Invalid chain_records"),
    ("chain-records-string", _set(chain_records="1"), "Invalid chain_records"),
    ("chain-records-bool", _set(chain_records=True), "Invalid chain_records"),
    (
        "empty-chain-with-a-tip",
        _set(chain_records=0),
        "chain_tip_record_hash must be null when chain_records is 0",
    ),
    ("tip-null-on-a-chain", _set(chain_tip_record_hash=None), "Invalid chain_tip_record_hash"),
    ("tip-malformed", _set(chain_tip_record_hash=NOT_HEX), "Invalid chain_tip_record_hash"),
    ("key-fingerprint-uppercase", _set(key_fingerprint=NOT_HEX), "Invalid key_fingerprint"),
    ("key-fingerprint-not-a-string", _set(key_fingerprint=None), "Invalid key_fingerprint"),
    ("key-id-mismatch", _set(key_id="znck_" + "0" * 32), "key_id does not match key_fingerprint"),
    ("manifest-hash-malformed", _set(manifest_sha256="abc"), "Invalid manifest_sha256"),
    ("manifest-hash-uppercase", _set(manifest_sha256=NOT_HEX), "Invalid manifest_sha256"),
    ("signed-at-impossible-date", _set(signed_at_utc="2026-13-01T00:00:00Z"), "Invalid signed_at_utc"),
    ("signed-at-not-a-string", _set(signed_at_utc=None), "Invalid signed_at_utc"),
    ("public-keys-not-an-object", _set(public_keys=ED_PEM), "Invalid public_keys object"),
    (
        "public-keys-missing-ml-dsa",
        lambda r: r["public_keys"].pop("ml_dsa_65_spki_pem"),
        "Invalid public_keys object",
    ),
    ("public-keys-extra-field", lambda r: r["public_keys"].update(rsa=ED_PEM), "Invalid public_keys object"),
    (
        "ed25519-pem-without-final-newline",
        _keys(ed25519_spki_pem=ED_PEM.rstrip("\n")),
        "Invalid or non-canonical ed25519_spki_pem",
    ),
    (
        "ed25519-pem-wrong-der-length",
        _keys(ed25519_spki_pem=ck.encode_canonical_pem("PUBLIC KEY", ED_DER[:-1])),
        "Invalid or non-canonical ed25519_spki_pem",
    ),
    (
        "ed25519-pem-wrong-label",
        _keys(ed25519_spki_pem=ck.encode_canonical_pem("PRIVATE KEY", ED_DER)),
        "Invalid or non-canonical ed25519_spki_pem",
    ),
    (
        "ml-dsa-pem-crlf",
        _keys(ml_dsa_65_spki_pem=ML_PEM.replace("\n", "\r\n")),
        "Invalid or non-canonical ml_dsa_65_spki_pem",
    ),
    (
        "ml-dsa-pem-not-a-string",
        _keys(ml_dsa_65_spki_pem=None),
        "Invalid or non-canonical ml_dsa_65_spki_pem",
    ),
    (
        "keys-do-not-hash-to-the-fingerprint",
        _set(key_fingerprint=OTHER_FP, key_id=ck.key_id_from_fingerprint(OTHER_FP)),
        "public_keys do not hash to key_fingerprint",
    ),
    ("signatures-not-an-object", _set(signatures=[]), "Invalid signatures object"),
    ("signatures-missing-ed25519", lambda r: r["signatures"].pop("ed25519"), "Invalid signatures object"),
    (
        "signatures-extra-field",
        lambda r: r["signatures"].update(rsa=SIG_ED),
        "Invalid signatures object",
    ),
    (
        "ed25519-signature-wrong-length",
        _sigs(ed25519=SHORT_SIG),
        "Invalid or non-canonical Ed25519 signature base64",
    ),
    (
        "ed25519-signature-non-canonical-padding",
        _sigs(ed25519=_non_canonical(SIG_ED)),
        "Invalid or non-canonical Ed25519 signature base64",
    ),
    (
        "ml-dsa-signature-not-base64",
        _sigs(ml_dsa_65="@" * len(SIG_ML)),
        "Invalid or non-canonical ML-DSA-65 signature base64",
    ),
    (
        "ml-dsa-signature-wrong-length",
        _sigs(ml_dsa_65=SIG_ML[:-4]),
        "Invalid or non-canonical ML-DSA-65 signature base64",
    ),
]


@pytest.mark.parametrize(("mutate", "error"), [(m, e) for _id, m, e in PACK_REFUSALS], ids=[c[0] for c in PACK_REFUSALS])
def test_pack_signature_refusals(mutate: Mutator, error: str) -> None:
    _assert_refused(ck.parse_and_validate_pack_sig(_pack_text(mutate)), error)


def test_pack_signature_that_is_not_json_is_refused() -> None:
    res = ck.parse_and_validate_pack_sig("{not json\n")
    assert res["ok"] is False
    assert set(res) == {"ok", "error"}
    assert res["error"].startswith("Invalid checkpoint.sig.json: ")


@pytest.mark.parametrize(
    "text",
    [
        _pack_text().rstrip("\n") + "\n" + _pack_text(),
        _pack_text().replace(",", ",\n", 1),
        _pack_text().rstrip("\n") + "\r\n",
        _pack_text().replace(",", ",\r", 1),
        _pack_text() + "\n",
    ],
    ids=["two-lines", "line-break-inside", "crlf-ending", "bare-cr-inside", "blank-line-after"],
)
def test_pack_signature_that_is_not_a_single_line_is_refused(text: str) -> None:
    _assert_refused(
        ck.parse_and_validate_pack_sig(text),
        "checkpoint.sig.json must be a single canonical JSON line",
    )


@pytest.mark.parametrize("text", ["[]\n", "null\n", '"text"\n', "{}\n"], ids=["array", "null", "string", "empty-object"])
def test_pack_signature_without_the_exact_keys_is_refused(text: str) -> None:
    _assert_refused(
        ck.parse_and_validate_pack_sig(text),
        "checkpoint.sig.json has unexpected or missing top-level keys",
    )


@pytest.mark.parametrize(
    "mutate",
    [_drop("manifest_sha256"), _drop("signatures"), _set(extra=1)],
    ids=["missing-manifest-hash", "missing-signatures", "unknown-key"],
)
def test_pack_signature_with_missing_or_unknown_keys_is_refused(mutate: Mutator) -> None:
    _assert_refused(
        ck.parse_and_validate_pack_sig(_pack_text(mutate)),
        "checkpoint.sig.json has unexpected or missing top-level keys",
    )


def test_pack_signature_that_is_valid_json_but_not_canonical_is_refused() -> None:
    canonical = ck.canonical_json(_pack_record())
    for text in (json.dumps(_pack_record(), sort_keys=True), json.dumps(_pack_record()), " " + canonical, canonical + " "):
        assert text != canonical
        _assert_refused(
            ck.parse_and_validate_pack_sig(text + "\n"),
            "checkpoint.sig.json is not byte-for-byte canonical JSON",
        )


def test_pack_canonical_serialization_error_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Defensive: every field is checked before this point, so no real file makes canonical_json raise."""
    text = _pack_text()

    def boom(_value: Any) -> str:
        raise ValueError("boom")

    monkeypatch.setattr(ck, "canonical_json", boom)
    _assert_refused(ck.parse_and_validate_pack_sig(text), "Canonical serialization error: boom")


# ---------------- decode_canonical_base64 ----------------


def test_canonical_base64_accepts_only_the_canonical_form() -> None:
    assert ck.decode_canonical_base64("QQ==") == b"A"
    assert ck.decode_canonical_base64("QUJD", 3) == b"ABC"
    assert ck.decode_canonical_base64("+/+/") == b"\xfb\xff\xbf"


@pytest.mark.parametrize(
    "text",
    [
        None,
        b"QUJD",
        1234,
        "",
        "QUJ",
        "QUJDR",
        "QUJDRA=",
        "QR==",  # same bytes as QQ==, but the unused bits are not zero
        "QUK=",  # same for the one-byte-short form
        "QQ=A",  # padding in the middle
        "QUJ=QQ==",
        "A===",  # padding without a full last group
        "====",
        "QQ===",
    ],
    ids=[
        "none",
        "bytes",
        "int",
        "empty",
        "length-3",
        "length-5",
        "length-7",
        "padding-bits-two-equals",
        "padding-bits-one-equals",
        "padding-then-data",
        "padding-in-the-middle-of-two-groups",
        "three-equals",
        "only-equals",
        "length-5-three-equals",
    ],
)
def test_canonical_base64_refuses_bad_padding_and_shape(text: Any) -> None:
    assert ck.decode_canonical_base64(text) is None


@pytest.mark.parametrize(
    "text",
    ["QU-_", "QUJ!", "QUJ\n", " UJD", "QUJ ", "QU\nD", "QU D", "QU\tD", "QUJ\u00e9", "QUJ\uff21", "QUJD QUJD", "QUJD\nQUJD"],
    ids=[
        "url-safe-alphabet",
        "punctuation",
        "trailing-newline",
        "leading-space",
        "trailing-space",
        "inner-newline",
        "inner-space",
        "inner-tab",
        "accented-letter",
        "fullwidth-letter",
        "spaced-groups",
        "newline-between-groups",
    ],
)
def test_canonical_base64_refuses_bad_alphabet_and_whitespace(text: str) -> None:
    assert ck.decode_canonical_base64(text) is None


def test_canonical_base64_refuses_a_wrong_decoded_length() -> None:
    assert ck.decode_canonical_base64("QUJD", 4) is None
    assert ck.decode_canonical_base64("QUJD", 2) is None
    assert ck.decode_canonical_base64("QQ==", 2) is None


# ---------------- verify_evidence_pack_signature ----------------


def _fake_signed_pack(tmp_path: Path, mutate: Mutator | None = None) -> Path:
    """A pack folder holding a well-formed signature file whose signature bytes are not real."""
    pack_dir = tmp_path / "pack"
    pack_dir.mkdir()
    (pack_dir / ck.PACK_SIG_NAME).write_text(_pack_text(mutate), encoding="utf-8", newline="")
    return pack_dir


def _verify_fake(pack_dir: Path, tmp_path: Path, **overrides: Any) -> dict[str, Any]:
    args: dict[str, Any] = {
        "pack_dir": str(pack_dir),
        "manifest_sha256": MANIFEST_SHA,
        "chain_records": 1,
        "chain_tip_record_hash": TIP_HASH,
        "default_zn_dir": str(tmp_path / "zn-home"),
        "require_signature": True,
    }
    args.update(overrides)
    return ck.verify_evidence_pack_signature(**args)


def test_pack_whose_chain_records_differ_from_chain_json_is_refused(tmp_path: Path) -> None:
    _backend()
    pack_dir = _fake_signed_pack(tmp_path)
    for wrong in (0, 2, 99):
        res = _verify_fake(pack_dir, tmp_path, chain_records=wrong)
        assert res == {
            "exit_code": 1,
            "present": True,
            "error": "checkpoint.sig.json chain_records does not match chain.json",
        }


def test_pack_whose_chain_tip_differs_from_chain_json_is_refused(tmp_path: Path) -> None:
    _backend()
    pack_dir = _fake_signed_pack(tmp_path)
    for wrong in ("b" * 64, GENESIS, None):
        res = _verify_fake(pack_dir, tmp_path, chain_tip_record_hash=wrong)
        assert res == {
            "exit_code": 1,
            "present": True,
            "error": "checkpoint.sig.json chain_tip_record_hash does not match chain.json",
        }


def test_pack_signed_over_an_empty_chain_refuses_a_chain_that_has_records(tmp_path: Path) -> None:
    _backend()
    pack_dir = _fake_signed_pack(tmp_path, _set(chain_records=0, chain_tip_record_hash=None))
    res = _verify_fake(pack_dir, tmp_path, chain_records=1, chain_tip_record_hash=TIP_HASH)
    assert res == {
        "exit_code": 1,
        "present": True,
        "error": "checkpoint.sig.json chain_records does not match chain.json",
    }
    # With zero records the tip given by the caller is ignored, so it cannot cause a tip mismatch:
    # the fake signature is what stops the pack here.
    res = _verify_fake(pack_dir, tmp_path, chain_records=0, chain_tip_record_hash="b" * 64)
    assert res["exit_code"] == 1
    assert res["error"] == "checkpoint.sig.json hybrid signature verification failed"


def test_pack_signed_by_another_key_than_expect_key_is_refused(tmp_path: Path) -> None:
    backend = _backend()
    key_dir, pack_dir, kp = _sign_pack(tmp_path, backend)
    manifest_sha = hashlib.sha256((pack_dir / "manifest.json").read_bytes()).hexdigest()
    for expect in ("b" * 64, kp["key_fingerprint"][::-1]):
        assert expect != kp["key_fingerprint"]
        res = ck.verify_evidence_pack_signature(
            pack_dir=str(pack_dir),
            manifest_sha256=manifest_sha,
            chain_records=1,
            chain_tip_record_hash=TIP_HASH,
            default_zn_dir=str(tmp_path / "zn-home"),
            key_dir=str(key_dir),
            expect_key=expect,
        )
        assert res == {
            "exit_code": 1,
            "present": True,
            "error": f"Pack signer {kp['key_fingerprint']} does not match --expect-key {expect}",
        }


def test_pack_whose_embedded_keys_differ_from_the_trusted_keys_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Defensive. The trusted key map is keyed by a hash of both public keys and the pack's embedded keys must
    hash to the same fingerprint, so one fingerprint cannot name two key pairs. Only a stubbed key map reaches this."""
    backend = _backend()
    key_dir, pack_dir, kp = _sign_pack(tmp_path, backend)
    manifest_sha = hashlib.sha256((pack_dir / "manifest.json").read_bytes()).hexdigest()
    real = ck.load_trusted_key_map(str(key_dir))[kp["key_fingerprint"]]
    for field in ("ed_pub_der", "mldsa_pub_der"):
        swapped = {**real, field: real[field][:-1] + bytes([real[field][-1] ^ 1])}
        monkeypatch.setattr(ck, "load_trusted_key_map", lambda _d, _z=None, s=swapped: {kp["key_fingerprint"]: s})
        res = ck.verify_evidence_pack_signature(
            pack_dir=str(pack_dir),
            manifest_sha256=manifest_sha,
            chain_records=1,
            chain_tip_record_hash=TIP_HASH,
            default_zn_dir=str(tmp_path / "zn-home"),
            key_dir=str(key_dir),
        )
        assert res == {
            "exit_code": 1,
            "present": True,
            "error": "Embedded public keys do not match trusted key material",
        }


@pytest.mark.parametrize("expect", ["abc", "A" * 64, "a" * 63, "a" * 65, "a" * 64 + "\n", 5])
def test_malformed_expect_key_is_refused_before_anything_is_read(tmp_path: Path, expect: Any) -> None:
    res = ck.verify_evidence_pack_signature(
        pack_dir=str(tmp_path / "missing-pack"),
        manifest_sha256=MANIFEST_SHA,
        chain_records=1,
        chain_tip_record_hash=TIP_HASH,
        default_zn_dir=str(tmp_path / "zn-home"),
        expect_key=expect,
    )
    assert res == {"exit_code": 2, "error": "Invalid --expect-key: must be 64 lowercase hex characters."}


def test_key_dir_that_is_missing_a_file_or_a_link_is_refused(tmp_path: Path) -> None:
    pack_dir = _fake_signed_pack(tmp_path)
    missing = tmp_path / "no-keys"
    res = _verify_fake(pack_dir, tmp_path, key_dir=str(missing))
    assert res == {"exit_code": 2, "error": f"--key-dir does not exist: {missing}"}

    a_file = tmp_path / "keys-file"
    a_file.write_text("x", encoding="utf-8")
    res = _verify_fake(pack_dir, tmp_path, key_dir=str(a_file))
    assert res == {"exit_code": 2, "error": f"--key-dir must be a regular directory: {a_file}"}

    real_dir = tmp_path / "real-keys"
    real_dir.mkdir()
    link = tmp_path / "keys-link"
    try:
        link.symlink_to(real_dir, target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    res = _verify_fake(pack_dir, tmp_path, key_dir=str(link))
    assert res == {"exit_code": 2, "error": f"--key-dir must be a regular directory: {link}"}
