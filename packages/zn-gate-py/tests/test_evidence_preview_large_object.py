"""The preview of a large object payload is built from the start of its serialisation only: the work (values
visited, text handed to the redaction engine) does not grow with the size of the payload, and the preview is
still redacted. The hash still covers the whole payload. Node.js twin: test/evidence_preview_large_object.test.js."""
import hashlib
import json

from zn_gate import evidence, rules

# Fake key, built in pieces.
KEY = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"


def _spy(monkeypatch):
    real = rules.redact_secrets
    seen = {"chars": 0}

    def spy(text, *a, **k):
        seen["chars"] += len(text)
        return real(text, *a, **k)

    monkeypatch.setattr(rules, "redact_secrets", spy)
    return seen


def _write(tmp_path, payload):
    return evidence.log_evidence({"agent": "test", "payload": payload, "verdict": "block"},
                                 str(tmp_path / "evidence.jsonl"))


def test_large_array_of_objects_preview_redacted_and_bounded(tmp_path, monkeypatch):
    items = [{"note": "token " + KEY, "n": 0}]
    items.extend({"note": "x" * 80, "n": i, "nested": {"a": ["y" * 20]}} for i in range(1, 100000))
    full = json.dumps(items, separators=(",", ":"), ensure_ascii=False)
    assert len(full) > 10 * 1024 * 1024
    seen = _spy(monkeypatch)
    # Count the nodes the preview walk visits.
    visited = {"n": 0}
    real_dump = json.dumps

    def counting_dumps(v, *a, **k):
        if a == () and k.get("separators") == (",", ":") and not isinstance(v, (list, dict)):
            visited["n"] += 1
        return real_dump(v, *a, **k)

    monkeypatch.setattr(evidence.json, "dumps", counting_dumps)
    rec = _write(tmp_path, items)
    monkeypatch.setattr(evidence.json, "dumps", real_dump)
    assert rec is not None
    assert rec["payload_preview"].startswith('[{"note":"token [REDACTED'), rec["payload_preview"]
    assert KEY[4:] not in rec["payload_preview"]
    assert len(rec["payload_preview"]) <= 120
    assert rec["payload_sha256"] == hashlib.sha256(full.encode("utf-8")).hexdigest()
    # The whole payload is serialised once (a single call on a container, not counted); the preview walk
    # dumps scalars one by one and stops after the first ~64 KB of text: a few thousand at most, out of ~700,000.
    assert visited["n"] < 5000, visited["n"]
    assert seen["chars"] < 4 * 64 * 1024, seen["chars"]


def test_large_string_in_object_is_cut_before_it_is_redacted(tmp_path, monkeypatch):
    payload = {"out": "run " + KEY + " " + "z" * (20 * 1024 * 1024), "after": "never read"}
    seen = _spy(monkeypatch)
    rec = _write(tmp_path, payload)
    assert rec["payload_preview"].startswith('{"out":"run [REDACTED'), rec["payload_preview"]
    assert KEY[4:] not in rec["payload_preview"]
    assert seen["chars"] < 4 * 64 * 1024, seen["chars"]


def test_key_block_that_ends_inside_the_lookahead_is_matched_whole(tmp_path):
    line = "TUlJRXZRSUJBREFOQmdrcWhraUc5dzBCQVFFRkFBU0NCS2N3Z2dTakFnRUFBb0lCQVFDN"
    block = "-----BEGIN PRIVATE KEY-----\n" + "\n".join([line] * 100) + "\n-----END PRIVATE KEY-----"
    rec = _write(tmp_path, [{"key": block}, "w" * (5 * 1024 * 1024)])
    assert line[:20] not in rec["payload_preview"], rec["payload_preview"]


def test_one_ten_mb_key_is_cut_before_it_is_written(tmp_path, monkeypatch):
    payload = {"k" * (10 * 1024 * 1024): "v", "after": 1}
    real_dump = json.dumps
    biggest = {"n": 0}

    def spying(v, *a, **k):
        # The single-key dict is the preview walk writing one key; the whole payload is dumped once for the hash.
        if isinstance(v, dict) and len(v) == 1:
            biggest["n"] = max(biggest["n"], *(len(str(x)) for x in v))
        return real_dump(v, *a, **k)

    monkeypatch.setattr(evidence.json, "dumps", spying)
    rec = _write(tmp_path, payload)
    monkeypatch.setattr(evidence.json, "dumps", real_dump)
    assert rec["payload_preview"].startswith('{"kkkk'), rec["payload_preview"][:20]
    assert len(rec["payload_preview"]) <= 120
    assert biggest["n"] <= 64 * 1024, biggest["n"]


def test_two_hundred_thousand_keys_stop_at_the_budget(tmp_path, monkeypatch):
    payload = {"key_%d" % i: "v%d" % i for i in range(200000)}
    real_dump = json.dumps
    calls = {"n": 0}

    def counting(v, *a, **k):
        if isinstance(v, dict) and len(v) == 1:
            calls["n"] += 1
        return real_dump(v, *a, **k)

    monkeypatch.setattr(evidence.json, "dumps", counting)
    rec = _write(tmp_path, payload)
    monkeypatch.setattr(evidence.json, "dumps", real_dump)
    assert rec["payload_preview"].startswith('{"key_0":"v0","key_1":"v1"'), rec["payload_preview"]
    assert len(rec["payload_preview"]) <= 120
    assert calls["n"] < 10000, calls["n"]
