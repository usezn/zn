# Signed Evidence Ledger Checkpoints (Ed25519 + ML-DSA-65)

`zn-gate` supports optional hybrid Ed25519 + ML-DSA-65 (FIPS 204) signatures over the evidence ledger chain head (checkpoints) and in evidence packs, verified by `zn-gate evidence --verify` and `zn-gate evidence pack --check DIR`.

Checkpoints are written by `zn-gate evidence keygen`, `zn-gate evidence checkpoint` and key rotation in both packages. Only the Node.js package (`zn-gate` on npm) also writes them automatically at intervals while it records events; the Python package (`zn-gate-py`) does not, so with it run `zn-gate evidence checkpoint` yourself (for example from a scheduled task). See [Automatic checkpoints](#automatic-checkpoints-nodejs-only).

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
# 1. Generate local hybrid Ed25519 + ML-DSA-65 keys and sign the first checkpoint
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

## The first checkpoint

`zn-gate evidence keygen` always signs the first checkpoint, in both packages:

- If the ledger has records, the first checkpoint covers all of them.
- If the ledger is empty or does not exist yet, it signs a genesis checkpoint with `record_count` `0`. It covers no records; it starts the checkpoint chain, so that `zn-gate evidence --verify` passes on an untampered ledger from the start.

Records added after the latest checkpoint are not covered until the next checkpoint, but they do not make `--verify` fail; it prints a warning when more than `evidence.checkpointIntervalRecords` (default `100`) of them are not covered. Because keygen always writes a first checkpoint, active keys with no checkpoint file (or an empty one) mean the file was removed, and `--verify` exits `1`. If you removed it on purpose, run `zn-gate evidence checkpoint` to start a new checkpoint chain.

After keygen, the Node.js package signs later checkpoints automatically (see below). The Python package does not: run `zn-gate evidence checkpoint` yourself, for example from a scheduled task.

## Automatic checkpoints (Node.js only)

Once keygen has signed the first checkpoint, the Node.js package signs a new checkpoint while it records an event when either:

- `evidence.checkpointIntervalRecords` records (default `100`) were added since the last checkpoint, or
- at least one record was added and `evidence.checkpointIntervalSeconds` seconds (default `3600`) have passed since the last checkpoint.

Both are counted from the latest checkpoint, including the genesis checkpoint keygen signs over an empty ledger. If there is no checkpoint at all, nothing is signed automatically: the checkpoint file was removed, and only `zn-gate evidence checkpoint` starts a new chain.

Set them in `config.json` next to the ledger (`~/.zn/config.json`, or `$ZN_HOME/config.json`); each must be a whole number of 1 or more, and any other value uses the default:

```json
{
  "evidence": {
    "checkpointIntervalRecords": 100,
    "checkpointIntervalSeconds": 3600
  }
}
```

Before it signs, it verifies the whole ledger hash chain and every existing checkpoint, the same checks as `zn-gate evidence checkpoint`, and the signed record count and tip come from that one verified read. If anything fails, it signs nothing, prints a warning (at most every 5 minutes) and goes on recording events; run `zn-gate evidence --verify` to see why. It never waits for another process that is writing a checkpoint: that record is skipped and a later one retries. It only uses ML-DSA-65 built into Node.js (OpenSSL 3.5 or later); it never starts an `openssl` program.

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
- `1`: Verification failed (tamper, broken chain, invalid signature, anchor mismatch, missing required checkpoints/signature, untrusted signer under `--require-signature`, active keys with a missing or empty checkpoint file, or truncated tail). `keygen` also exits `1` when the key folder or a private key file cannot be made private.
- `2`: Invalid CLI arguments.
- `3`: ML-DSA-65 is not available. The Node.js package needs Node.js built with OpenSSL 3.5 or later, or a trusted OpenSSL 3.5+ `openssl` program; the Python package always needs a trusted OpenSSL 3.5+ `openssl` program.

## Which `openssl` program is trusted

A signature check is only as good as the program that runs it, so an `openssl` program is used only when ordinary accounts cannot change it:

- Linux and macOS: the program, after following links, and every folder above it must be owned by root and not writable by group or others (for example `/usr/bin/openssl`). A copy installed by your own account, such as a Homebrew install owned by you, is not used.
- Windows: only an `openssl.exe` (never `.cmd` or `.bat`) that only SYSTEM, Administrators or TrustedInstaller can change, in a folder they alone can change (for example under `C:\Program Files`).

`ZN_OPENSSL_BIN` and the folders on `PATH` are only looked at for such programs; any other is skipped.

### On macOS

The `openssl` that comes with macOS (`/usr/bin/openssl`) is LibreSSL, which has no ML-DSA-65, and a Homebrew install owned by your account is not trusted (see above). So on a Mac:

- **Node.js package:** use a Node.js whose built-in OpenSSL is 3.5 or later. Check it with `node -p process.versions.openssl`; if it prints `3.5` or higher, checkpoints are signed by Node.js itself and no `openssl` program is needed.
- **Python package:** it always runs an `openssl` program, so it needs OpenSSL 3.5 or later installed by an administrator where only root can change it (the program and every folder above it owned by root), named with `ZN_OPENSSL_BIN` when it is not in `/usr/local/bin` or `/opt/homebrew/bin`. Check the owner with `ls -l` on the program and its folders. With only the system `openssl` and a Homebrew install of your own, the Python package cannot sign checkpoints on a Mac and exits with `3`; use the Node.js package for checkpoints there.

The evidence log and its hash chain (`zn-gate evidence --verify`) work without checkpoints.

## Private key permissions

Keys are refused unless only your account can read them. Linux and macOS: the key folder and private key files must be owned by you, with no access for group or others (`0700` and `0600`). Windows: their access list may only grant access to your account, SYSTEM and Administrators; if the access list cannot be read, the key is refused.

When `zn-gate evidence keygen` (or `--rotate`) writes keys, it first makes the key folder private: on Windows it removes inherited access entries and grants full control to your account only (with `icacls`), then checks the result with the rule above. After writing, it checks each private key file the same way. If any step fails, it removes the files it wrote and exits `1`. If the folder has explicit access entries for other accounts, keygen refuses it: use a new folder, or remove those entries first.
