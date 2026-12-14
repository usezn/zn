# Signed Evidence Ledger Checkpoints (Ed25519 + ML-DSA-65)

`zn-gate` supports optional hybrid Ed25519 + ML-DSA-65 (FIPS 204) signatures over the evidence ledger chain head at intervals and in evidence packs, verified by `zn-gate evidence --verify` and `zn-gate evidence pack --check DIR`.

## What a signed checkpoint proves — and what it does not

**What it proves:**

- Whoever held both local private keys (Ed25519 and ML-DSA-65) signed that the ledger chain had `record_count` records ending at `tip_record_hash`.
- Both signatures must verify (AND-combiner).
- When compared against a checkpoint or 64-hex key fingerprint saved outside the machine (`--anchor`, `--key-dir`, `--expect-key`), it detects whole-log rewrite, truncation below the anchored record count, and rollback to an earlier checkpoint.

**What it does not prove:**

- **Not a trusted timestamp:** `timestamp_utc` comes from the local system clock, not a third-party timestamping authority.
- **The signer is the audited party:** Keys stay local (`~/.zn/keys/` or `$ZN_HOME/keys/`) and are never sent anywhere. Anyone who holds the local private keys can rewrite the ledger and re-sign it with backdated timestamps unless checkpoints and key fingerprints are copied off-host.
- **Uncheckpointed tail:** Records appended after the last checkpoint are not covered until the next checkpoint is written.
- **No external anchor:** Without an off-host anchor (`--anchor`) or `--require-checkpoints`, deleting or rolling back the ledger, sidecar, and keys together cannot be detected locally.

## Quick start

```bash
# 1. Generate local hybrid Ed25519 + ML-DSA-65 keys (and sign the initial checkpoint if the ledger is non-empty)
zn-gate evidence keygen

# 2. Save the printed 64-hex key fingerprint and latest checkpoint line outside the machine
zn-gate evidence checkpoint --print > /path/to/offhost/anchor.jsonl

# 3. Verify the ledger and checkpoints against the off-host anchor and expected key fingerprint
zn-gate evidence --verify --require-checkpoints \
  --anchor /path/to/offhost/anchor.jsonl \
  --expect-key <64-hex-key-fingerprint>

# 4. Write and verify a signed evidence pack
zn-gate evidence pack --out ./audit-pack
zn-gate evidence pack --check ./audit-pack --require-signature --expect-key <64-hex-key-fingerprint>
```

## Key rotation and suspected key compromise

- **Planned rotation:** Run `zn-gate evidence keygen --rotate`. The command persists the new key pair to `pending-*` files first, signs a terminal handoff checkpoint with the old key, archives the old public keys under `trusted/<key_id>/`, installs the new key pair (removing the old private keys), and signs the first checkpoint with the new key. If interrupted mid-rotation, re-run `zn-gate evidence keygen --rotate` to resume or cleanly restart.
- **Suspected key compromise:** Signed rotation cannot revoke a stolen private key because an attacker holding the old key can sign a competing handoff. After a suspected compromise, move the existing ledger and sidecar aside, generate a fresh key pair, start a new chain, and anchor the new fingerprint off-host.

## Truncated-tail sidecar recovery

If `~/.zn/evidence.checkpoints.jsonl` ends with an incomplete line (for example after a crash or disk-full write), `zn-gate evidence --verify` exits `1` and reports a truncated tail:

1. Back up `evidence.checkpoints.jsonl` before editing.
2. Remove only the incomplete trailing bytes after the last newline so the file ends on a complete JSON line.
3. Re-run `zn-gate evidence --verify` to confirm all remaining checkpoints verify.
4. If `pending-*.key` files exist in `~/.zn/keys/` (crash during key rotation), re-run `zn-gate evidence keygen --rotate` to resume or cleanly restart the rotation.
5. Otherwise run `zn-gate evidence checkpoint` to write a fresh checkpoint for the current ledger tip.

## Exit codes

- `0`: Verified OK.
- `1`: Verification failed (tamper, broken chain, invalid signature, anchor mismatch, missing required checkpoints/signature, untrusted signer under `--require-signature`, active keys with missing sidecar, or truncated tail).
- `2`: Invalid CLI arguments.
- `3`: ML-DSA-65 runtime backend unavailable (requires Node.js with OpenSSL 3.5+ ML-DSA-65 support or an OpenSSL 3.5+ CLI binary on `PATH`).
