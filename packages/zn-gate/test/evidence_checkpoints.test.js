'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const { tempDir } = require('./helpers/tmp');
const evidence = require('../lib/evidence');
const ck = require('../lib/evidence_checkpoints');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const VECTORS_PATH = path.join(__dirname, 'fixtures', 'checkpoint-vectors.json');

function runCli(args, envExtra = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ZN_STATS: 'off', ...envExtra },
  });
}

function makeLedger(dir, count = 3) {
  const ledgerPath = path.join(dir, 'evidence.jsonl');
  for (let i = 0; i < count; i++) {
    evidence.logEvidence(
      { agent: 'test-agent', action: 'tool_call', verdict: 'allow', payload: `event-${i}` },
      ledgerPath,
      { noStats: true, noAutoCheckpoint: true, _plainPreview: true },
    );
  }
  return ledgerPath;
}

function flipFirstBitB64(b64) {
  const buf = Buffer.from(b64, 'base64');
  buf[0] ^= 0x01;
  return buf.toString('base64');
}

/* ---------------- 1. Shared Fixed Test Vectors ---------------- */

test('shared fixed test vectors: canonical JSON, hashes, key fingerprint, and hybrid verification', () => {
  const vec = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'));
  const edDer = ck.decodeCanonicalPem(vec.ed25519_spki_pem, 'PUBLIC KEY', ck.ED25519_SPKI_LEN);
  const mlDer = ck.decodeCanonicalPem(vec.ml_dsa_65_spki_pem, 'PUBLIC KEY', ck.MLDSA65_SPKI_LEN);
  assert.ok(edDer && mlDer);
  assert.equal(ck.computeKeyFingerprint(edDer, mlDer), vec.key_fingerprint);
  assert.equal(ck.keyIdFromFingerprint(vec.key_fingerprint), vec.key_id);

  assert.equal(ck.canonicalJson(vec.checkpoint.body), vec.checkpoint.canonical_body);
  const ckIn = ck.checkpointSigningInput(vec.checkpoint.body);
  assert.equal(crypto.createHash('sha256').update(ckIn).digest('hex'), vec.checkpoint.signing_input_sha256);

  const parsedCk = ck.parseAndValidateCheckpointLine(vec.checkpoint.canonical_line);
  assert.equal(parsedCk.ok, true, parsedCk.error);

  assert.equal(ck.canonicalJson(vec.pack_sig.body), vec.pack_sig.canonical_body);
  const pkIn = ck.packSigningInput(vec.pack_sig.body);
  assert.equal(crypto.createHash('sha256').update(pkIn).digest('hex'), vec.pack_sig.signing_input_sha256);
  const parsedPk = ck.parseAndValidatePackSig(vec.pack_sig.canonical_line + '\n');
  assert.equal(parsedPk.ok, true, parsedPk.error);

  const backend = ck.probeBackend({ allowSubprocess: true });
  if (backend.available) {
    assert.equal(
      ck.verifyHybrid(parsedCk.signingInput, vec.ed25519_spki_pem, vec.ml_dsa_65_spki_pem, parsedCk.edSigBuf, parsedCk.mlSigBuf, backend),
      true,
    );
    const badMl = Buffer.from(parsedCk.mlSigBuf);
    badMl[0] ^= 0x01;
    assert.equal(
      ck.verifyHybrid(parsedCk.signingInput, vec.ed25519_spki_pem, vec.ml_dsa_65_spki_pem, parsedCk.edSigBuf, badMl, backend),
      false,
    );
    assert.equal(
      ck.verifyHybrid(parsedPk.signingInput, vec.ed25519_spki_pem, vec.ml_dsa_65_spki_pem, parsedPk.edSigBuf, parsedPk.mlSigBuf, backend),
      true,
    );
  }
});

/* ---------------- 2. Strict Validators (Conditions 3 & 4, Round-Trip) ---------------- */

test('strict validators reject non-canonical PEM, non-canonical base64, invalid dates, ints > 2^53-1, duplicate keys', () => {
  const vec = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'));

  // non-canonical PEM (CRLF, missing trailing LF, wrong line wrap)
  const crlfPem = vec.ed25519_spki_pem.replace(/\n/g, '\r\n');
  assert.equal(ck.decodeCanonicalPem(crlfPem, 'PUBLIC KEY', ck.ED25519_SPKI_LEN), null);
  assert.equal(ck.decodeCanonicalPem(vec.ed25519_spki_pem.trimEnd(), 'PUBLIC KEY', ck.ED25519_SPKI_LEN), null);
  const mlBody = vec.ml_dsa_65_spki_pem.split('\n').slice(1, -2).join('');
  const badWrap = `-----BEGIN PUBLIC KEY-----\n${mlBody}\n-----END PUBLIC KEY-----\n`;
  assert.equal(ck.decodeCanonicalPem(badWrap, 'PUBLIC KEY', ck.MLDSA65_SPKI_LEN), null);

  // non-canonical base64 (non-zero trailing padding bits on 64-byte sig: 64 % 3 == 1 -> last data char has 4 padding bits)
  const ed64 = Buffer.alloc(64, 0x41);
  const canonB64 = ed64.toString('base64');
  assert.ok(ck.decodeCanonicalBase64(canonB64, 64));
  // Change the last non-'=' base64 character by +1 (sets an unused padding bit while decoding to identical bytes!)
  const idx = canonB64.indexOf('=') - 1;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const altChar = alphabet[(alphabet.indexOf(canonB64[idx]) + 1) % 64];
  const nonCanonB64 = canonB64.slice(0, idx) + altChar + canonB64.slice(idx + 1);
  assert.equal(Buffer.from(nonCanonB64, 'base64').equals(ed64), true);
  assert.equal(ck.decodeCanonicalBase64(nonCanonB64, 64), null);

  // Calendar dates
  assert.equal(ck.isValidUtcTimestamp('2026-12-10T07:00:00Z'), true);
  assert.equal(ck.isValidUtcTimestamp('2024-02-29T23:59:59Z'), true);
  assert.equal(ck.isValidUtcTimestamp('2026-02-29T00:00:00Z'), false);
  assert.equal(ck.isValidUtcTimestamp('2026-99-01T00:00:00Z'), false);
  assert.equal(ck.isValidUtcTimestamp('2026-12-10T07:00:00Z\n'), false);

  // Stored-bytes canonical round-trip rejects extra space, 1.0, duplicate keys, unknown field, > 2^53 - 1
  const line = vec.checkpoint.canonical_line;
  assert.equal(ck.parseAndValidateCheckpointLine(line.replace(':', ': ')).ok, false);
  assert.equal(ck.parseAndValidateCheckpointLine(line.replace('"version":1', '"version":1.0')).ok, false);
  assert.equal(ck.parseAndValidateCheckpointLine(line.replace('"version":1', '"version":1,"version":1')).ok, false);
  assert.equal(ck.parseAndValidateCheckpointLine(line.replace('"version":1', '"extra":1,"version":1')).ok, false);
  assert.equal(ck.parseAndValidateCheckpointLine(line.replace('"record_count":42', '"record_count":9007199254740992')).ok, false);
});

/* ---------------- 3. End-to-End Keygen, Verify, Tamper, Rollback, Anchor, Exit 3 ---------------- */

test('keygen, verify, ledger rewrite (step 8f), sidecar deletion, rollback + --anchor, bit-flip, exit 3', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: true });
  if (!backend.available) {
    t.skip('ML-DSA-65 backend unavailable');
    return;
  }
  const dir = tempDir(t, 'zn-ck-e2e-');
  const ledgerPath = makeLedger(dir, 3);
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);

  // Missing backend -> exit 3 without touching disk
  const prevDisable = process.env.ZN_TEST_DISABLE_MLDSA;
  process.env.ZN_TEST_DISABLE_MLDSA = '1';
  try {
    const r3 = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
    assert.equal(r3.exitCode, 3);
    assert.equal(fs.existsSync(keyDir), false);
  } finally {
    if (prevDisable === undefined) delete process.env.ZN_TEST_DISABLE_MLDSA;
    else process.env.ZN_TEST_DISABLE_MLDSA = prevDisable;
  }

  // Keygen writes keys + initial checkpoint
  const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(kg.exitCode, 0, kg.error);
  assert.match(kg.key_fingerprint, /^[0-9a-f]{64}$/);
  assert.ok(kg.initial_checkpoint);
  assert.equal(kg.initial_checkpoint.record_count, 3);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(keyDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(keyDir, ck.KEY_FILES.edPriv)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(sidecarPath).mode & 0o777, 0o600);
  }

  // Verify passes
  const v1 = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger, expectKey: kg.key_fingerprint });
  assert.equal(v1.exitCode, 0, v1.error);
  assert.equal(v1.verified_count, 1);

  // Save off-host anchor file + inline anchor
  const anchorFile = path.join(dir, 'anchor.jsonl');
  fs.writeFileSync(anchorFile, v1.latest_line + '\n', 'utf8');
  const inlineAnchor = `${v1.latest_checkpoint_hash}:${v1.latest_record_count}`;

  // Append 2 more records and checkpoint again
  for (let i = 0; i < 2; i++) {
    evidence.logEvidence({ agent: 'a', action: 'b', verdict: 'allow', payload: `more-${i}` }, ledgerPath, { noStats: true, noAutoCheckpoint: true, _plainPreview: true });
  }
  const c2 = ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(c2.exitCode, 0, c2.error);
  assert.equal(c2.checkpoint.record_count, 5);

  // Verify with both file anchor and inline anchor passes
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger, anchor: anchorFile }).exitCode, 0);
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger, anchor: inlineAnchor }).exitCode, 0);

  // Missing backend when sidecar exists -> exit 3
  process.env.ZN_TEST_DISABLE_MLDSA = '1';
  try {
    assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 3);
  } finally {
    delete process.env.ZN_TEST_DISABLE_MLDSA;
  }

  // Step 8f: rewrite entire ledger cleanly while keeping sidecar intact -> caught WITHOUT --anchor!
  const origLedger = fs.readFileSync(ledgerPath, 'utf8');
  const origSidecar = fs.readFileSync(sidecarPath, 'utf8');
  fs.unlinkSync(ledgerPath);
  makeLedger(dir, 5);
  const vRewrite = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(vRewrite.exitCode, 1);
  assert.match(vRewrite.error, /tip_record_hash does not match ledger record/);
  fs.writeFileSync(ledgerPath, origLedger, 'utf8');

  // Bit-flip in Ed25519 sig -> exit 1
  const lines = origSidecar.trim().split('\n');
  const rec0 = JSON.parse(lines[0]);
  const badEd = { ...rec0, signatures: { ...rec0.signatures, ed25519: flipFirstBitB64(rec0.signatures.ed25519) } };
  fs.writeFileSync(sidecarPath, [ck.canonicalJson(badEd), ...lines.slice(1)].join('\n') + '\n', 'utf8');
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 1);

  // Bit-flip in ML-DSA-65 sig -> exit 1
  const badMl = { ...rec0, signatures: { ...rec0.signatures, ml_dsa_65: flipFirstBitB64(rec0.signatures.ml_dsa_65) } };
  fs.writeFileSync(sidecarPath, [ck.canonicalJson(badMl), ...lines.slice(1)].join('\n') + '\n', 'utf8');
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 1);

  // Rollback ledger + sidecar to 3 records and check against 5-record anchor -> exit 1
  const anchor5 = `${c2.checkpoint.checkpoint_hash}:5`;
  fs.writeFileSync(sidecarPath, lines[0] + '\n', 'utf8');
  const ledgerLines = origLedger.trim().split('\n');
  fs.writeFileSync(ledgerPath, ledgerLines.slice(0, 3).join('\n') + '\n', 'utf8');
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger, anchor: anchor5 }).exitCode, 1);

  // Delete sidecar with active keys present -> exit 1
  fs.unlinkSync(sidecarPath);
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 1);

  // Delete keys too, then --require-checkpoints -> exit 1; without it -> exit 0 ("no signed checkpoints")
  fs.rmSync(keyDir, { recursive: true, force: true });
  assert.equal(ck.verifyCheckpoints({ ledgerPath, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger, requireCheckpoints: true }).exitCode, 1);
  const vNone = ck.verifyCheckpoints({ ledgerPath, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(vNone.exitCode, 0);
  assert.equal(vNone.hasCheckpoints, false);
});

/* ---------------- 4. Rotation, Terminal Handoff & Crash Recovery ---------------- */

test('rotation, terminal handoff enforcement, and crash recovery including partial Step 4', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: true });
  if (!backend.available) {
    t.skip('ML-DSA-65 backend unavailable');
    return;
  }
  const dir = tempDir(t, 'zn-ck-rot-');
  const ledgerPath = makeLedger(dir, 3);
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);

  const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(kg.exitCode, 0);
  const k1Fp = kg.key_fingerprint;

  // Crash before Step 2 (stop after Step 1: pending-* exists, no handoff)
  const stop1 = ck.rotateKeys({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger, _stopAfterStep: 1 });
  assert.equal(stop1.exitCode, 0);
  assert.equal(fs.existsSync(path.join(keyDir, ck.PENDING_FILES.edPriv)), true);
  // Re-running rotate removes stale pending-* and succeeds cleanly
  const rot1 = ck.rotateKeys({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(rot1.exitCode, 0, rot1.error);
  const k2Fp = rot1.key_fingerprint;
  assert.notEqual(k2Fp, k1Fp);
  assert.notEqual(k2Fp, stop1.pending_fingerprint);
  // Old K1 private key is replaced (no longer K1)
  assert.equal(fs.existsSync(path.join(keyDir, ck.PENDING_FILES.edPriv)), false);
  // --expect-key with pre-rotation K1 follows handoff chain and prints rotation notice
  const vRot = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger, expectKey: k1Fp });
  assert.equal(vRot.exitCode, 0, vRot.error);
  assert.match(vRot.rotation_notice, new RegExp(k2Fp));

  // Crash after Step 2 (handoff written by K2 to K3, K2 still active!)
  const stop2 = ck.rotateKeys({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger, _stopAfterStep: 2 });
  assert.equal(stop2.exitCode, 0);
  const k3Fp = stop2.pending_fingerprint;

  // manual createCheckpoint MUST refuse to sign with K2 after terminal handoff!
  const refused = ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(refused.exitCode, 1);
  assert.match(refused.error, /incomplete key rotation/i);

  // auto-checkpoint in logEvidence MUST also refuse to sign after terminal handoff!
  ck._resetAutoBackoff();
  const autoRes = ck.maybeAutoCheckpoint({
    ledgerPath,
    verifyLedgerFn: evidence.verifyEvidenceLedger,
    intervalRecords: 1,
    keyDir,
    sidecarPath,
  });
  assert.equal(autoRes, null);

  // simulate partial Step 4 crash (archive K2 pubkeys, move 2 of 4 pending-* files to checkpoint-*, leave 2 pending)
  const k2Pub = ck.loadTrustedKeyMap(keyDir).get(k2Fp);
  const k2TrustDir = path.join(keyDir, 'trusted', k2Pub.key_id);
  fs.mkdirSync(k2TrustDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(k2TrustDir, 'ed25519.pub'), k2Pub.edPubPem, { mode: 0o600 });
  fs.writeFileSync(path.join(k2TrustDir, 'mldsa65.pub'), k2Pub.mldsaPubPem, { mode: 0o600 });
  fs.renameSync(path.join(keyDir, ck.PENDING_FILES.edPriv), path.join(keyDir, ck.KEY_FILES.edPriv));
  fs.renameSync(path.join(keyDir, ck.PENDING_FILES.edPub), path.join(keyDir, ck.KEY_FILES.edPub));

  // Mismatched active pair (ed25519 is K3, mldsa65 is still K2) must NOT be accepted for signing!
  assert.throws(() => ck.loadVerifiedActiveKeyPair(keyDir, backend));

  // Re-running --rotate resumes partial Step 4, installs remaining 2 files, and writes K3's initial checkpoint!
  const resumed = ck.rotateKeys({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(resumed.exitCode, 0, resumed.error);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.key_fingerprint, k3Fp);
  const vFinal = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger, expectKey: k1Fp });
  assert.equal(vFinal.exitCode, 0, vFinal.error);
  assert.equal(vFinal.key_fingerprint, k3Fp);
});

/* ---------------- 5. Evidence Pack Signing & Verification ---------------- */

test('evidence pack signing and verification (trusted, embedded-only, --require-signature, tamper)', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: true });
  if (!backend.available) {
    t.skip('ML-DSA-65 backend unavailable');
    return;
  }
  const dir = tempDir(t, 'zn-ck-pack-');
  const ledgerPath = makeLedger(dir, 2);
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
  const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(kg.exitCode, 0);

  const packDir = path.join(dir, 'pack');
  const res = evidence.writeEvidencePack(packDir, { generator: 'zn-gate test', keyDir }, ledgerPath);
  assert.equal(res.signature.signed, true);
  assert.equal(res.signature.key_fingerprint, kg.key_fingerprint);

  // Trusted check with --key-dir
  const chk1 = evidence.checkEvidencePack(packDir, { keyDir, requireSignature: true });
  assert.equal(chk1.ok, true, JSON.stringify(chk1.problems));
  assert.match(chk1.signature.statusText, /SIGNED \(trusted key/);

  // Embedded-only check (empty keyDir): fails with --require-signature, passes without it
  const emptyKeyDir = path.join(dir, 'empty-keys');
  fs.mkdirSync(emptyKeyDir, { mode: 0o700 });
  const chkEmbFail = evidence.checkEvidencePack(packDir, { keyDir: emptyKeyDir, requireSignature: true });
  assert.equal(chkEmbFail.ok, false);
  assert.equal(chkEmbFail.exitCode, 1);

  const chkEmbOk = evidence.checkEvidencePack(packDir, { keyDir: emptyKeyDir, requireSignature: false });
  assert.equal(chkEmbOk.ok, true);
  assert.match(chkEmbOk.signature.statusText, /embedded key only/);

  // No --key-dir: the local key folder under ZN_HOME is used (znHome from stats.js). It returns a result, not a throw.
  const savedZnHome = process.env.ZN_HOME;
  try {
    process.env.ZN_HOME = dir; // dir/keys is the key folder created above
    const chkHome = evidence.checkEvidencePack(packDir);
    assert.equal(chkHome.ok, true, JSON.stringify(chkHome.problems));
    assert.match(chkHome.signature.statusText, /SIGNED \(trusted key/);
    process.env.ZN_HOME = path.join(dir, 'no-such-home');
    const chkNoHome = evidence.checkEvidencePack(packDir, { requireSignature: true });
    assert.equal(chkNoHome.ok, false);
    assert.equal(chkNoHome.exitCode, 1);
  } finally {
    if (savedZnHome === undefined) delete process.env.ZN_HOME;
    else process.env.ZN_HOME = savedZnHome;
  }

  // Tamper checkpoint.sig.json (flip one bit of the ML-DSA-65 signature) -> fails
  const sigPath = path.join(packDir, ck.PACK_SIG_NAME);
  const origSig = fs.readFileSync(sigPath, 'utf8');
  const sigObj = JSON.parse(origSig);
  const badSig = { ...sigObj, signatures: { ...sigObj.signatures, ml_dsa_65: flipFirstBitB64(sigObj.signatures.ml_dsa_65) } };
  fs.writeFileSync(sigPath, ck.canonicalJson(badSig) + '\n', 'utf8');
  const chkTamper = evidence.checkEvidencePack(packDir, { keyDir });
  assert.equal(chkTamper.ok, false);
  assert.equal(chkTamper.exitCode, 1);

  // Restore the signature: the pack verifies again
  fs.writeFileSync(sigPath, origSig, 'utf8');
  const chkRestored = evidence.checkEvidencePack(packDir, { keyDir, requireSignature: true });
  assert.equal(chkRestored.ok, true, JSON.stringify(chkRestored.problems));

  // Tamper manifest.json after signing (every listed file still matches it) -> fails on manifest_sha256
  const manifestPath = path.join(packDir, 'manifest.json');
  const manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifestObj.tampered_after_signing = true;
  fs.writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2) + '\n', 'utf8');
  const chkManifest = evidence.checkEvidencePack(packDir, { keyDir });
  assert.equal(chkManifest.ok, false);
  assert.equal(chkManifest.exitCode, 1);
  assert.match(JSON.stringify(chkManifest), /manifest_sha256 does not match manifest\.json/);
});

/* ---------------- 6. Hook Auto-Checkpointing, Backoff, File Safety & Truncated Tail ---------------- */

test('auto-checkpointing in logEvidence, symlink refusal, and truncated-tail recovery procedure', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: false });
  if (!backend.available) {
    t.skip('Native node:crypto ML-DSA-65 unavailable');
    return;
  }
  const dir = tempDir(t, 'zn-ck-auto-');
  const ledgerPath = path.join(dir, 'evidence.jsonl');
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
  const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(kg.exitCode, 0);
  // keygen on an empty ledger signs a genesis checkpoint, so --verify passes before any record.
  assert.equal(kg.initial_checkpoint.record_count, 0);
  assert.match(kg.note, /genesis checkpoint/);
  const vEmpty = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(vEmpty.exitCode, 0, vEmpty.error);
  assert.equal(vEmpty.latest_record_count, 0);

  // Append 3 records with checkpointIntervalRecords=3 -> auto-checkpoint fires on 3rd record
  for (let i = 0; i < 3; i++) {
    evidence.logEvidence(
      { agent: 'a', action: 'b', verdict: 'allow', payload: `auto-${i}` },
      ledgerPath,
      { noStats: true, _plainPreview: true, checkpointIntervalRecords: 3, keyDir, sidecarPath },
    );
  }
  const vAuto = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(vAuto.exitCode, 0, vAuto.error);
  assert.equal(vAuto.verified_count, 2);
  assert.equal(vAuto.latest_record_count, 3);

  // truncated-tail sidecar reports truncated_tail=true and recovery procedure including mid-handoff
  fs.appendFileSync(sidecarPath, '{"algorithm":"ed25519+ml-dsa-65","broken');
  const vTrunc = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(vTrunc.exitCode, 1);
  assert.equal(vTrunc.truncated_tail, true);
  assert.match(vTrunc.error, /Recovery procedure:/);
  assert.match(vTrunc.error, /keygen --rotate/);

  // Symlinked sidecar refused
  if (process.platform !== 'win32') {
    const symSidecar = path.join(dir, 'sym.jsonl');
    fs.symlinkSync(sidecarPath, symSidecar);
    const vSym = ck.verifyCheckpoints({ ledgerPath, sidecarPath: symSidecar, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
    assert.equal(vSym.exitCode, 1);
    assert.match(vSym.error, /Refused symlink/);
  }
});

test('auto-checkpoint: count and tip from one verified read; nothing signed over a tampered ledger or sidecar', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: false });
  if (!backend.available) {
    t.skip('Native node:crypto ML-DSA-65 unavailable');
    return;
  }
  const verifyLedgerFn = evidence.verifyEvidenceLedger;
  const sidecarLines = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.length > 0) : []);
  const log = (ledgerPath, keyDir, sidecarPath, payload, extra = {}) => evidence.logEvidence(
    { agent: 'a', action: 'b', verdict: 'allow', payload },
    ledgerPath,
    { noStats: true, _plainPreview: true, checkpointIntervalRecords: 1, keyDir, sidecarPath, ...extra },
  );
  const setup = (prefix, records) => {
    const dir = tempDir(t, prefix);
    const ledgerPath = records > 0 ? makeLedger(dir, records) : path.join(dir, 'evidence.jsonl');
    const keyDir = path.join(dir, 'keys');
    const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
    const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn });
    assert.equal(kg.exitCode, 0, kg.error);
    return { dir, ledgerPath, keyDir, sidecarPath };
  };
  const tamperLedgerRecord = (ledgerPath, index) => {
    const lines = fs.readFileSync(ledgerPath, 'utf8').split('\n').filter((l) => l.length > 0);
    const rec = JSON.parse(lines[index]);
    rec.payload_preview = 'changed after the fact';
    lines[index] = JSON.stringify(rec);
    fs.writeFileSync(ledgerPath, lines.join('\n') + '\n', 'utf8');
  };

  // 1. Another writer appends between our write and the checkpoint: the signed pair must be
  //    (record_count, tip) of one ledger read, never (N+1, hash of record N).
  {
    const s = setup('zn-ck-race-', 0);
    ck._resetAutoBackoff();
    let other = null;
    const mine = log(s.ledgerPath, s.keyDir, s.sidecarPath, 'mine', {
      _beforeAutoCheckpoint: () => {
        other = log(s.ledgerPath, s.keyDir, s.sidecarPath, 'other writer', { noAutoCheckpoint: true });
      },
    });
    assert.ok(mine && other);
    const lines = sidecarLines(s.sidecarPath);
    assert.equal(lines.length, 2); // genesis + this one
    const cp = JSON.parse(lines[1]);
    assert.equal(cp.record_count, 2);
    assert.equal(cp.tip_record_hash, other.record_hash);
    assert.notEqual(cp.tip_record_hash, mine.record_hash);
    const v = ck.verifyCheckpoints({ ledgerPath: s.ledgerPath, sidecarPath: s.sidecarPath, keyDir: s.keyDir, verifyLedgerFn });
    assert.equal(v.exitCode, 0, v.error);
    // Later checkpoints keep verifying.
    ck._resetAutoBackoff();
    log(s.ledgerPath, s.keyDir, s.sidecarPath, 'next');
    const v2 = ck.verifyCheckpoints({ ledgerPath: s.ledgerPath, sidecarPath: s.sidecarPath, keyDir: s.keyDir, verifyLedgerFn });
    assert.equal(v2.exitCode, 0, v2.error);
    assert.equal(v2.verified_count, 3);
    assert.equal(v2.latest_record_count, 3);
  }

  // 2. Tampered ledger, only the genesis checkpoint yet -> no checkpoint is signed.
  {
    const s = setup('zn-ck-tamper-ledger-first-', 0);
    makeLedger(s.dir, 2);
    tamperLedgerRecord(s.ledgerPath, 0);
    ck._resetAutoBackoff();
    assert.ok(log(s.ledgerPath, s.keyDir, s.sidecarPath, 'after tamper'));
    assert.equal(sidecarLines(s.sidecarPath).length, 1);
    assert.equal(JSON.parse(sidecarLines(s.sidecarPath)[0]).record_count, 0);
  }

  // 2b. Checkpoint file deleted after keygen -> the hook path never starts a new chain over it,
  //     and --verify reports the deletion.
  {
    const s = setup('zn-ck-deleted-sidecar-', 0);
    fs.unlinkSync(s.sidecarPath);
    ck._resetAutoBackoff();
    for (let i = 0; i < 3; i++) assert.ok(log(s.ledgerPath, s.keyDir, s.sidecarPath, `after delete ${i}`));
    assert.equal(sidecarLines(s.sidecarPath).length, 0);
    const v = ck.verifyCheckpoints({ ledgerPath: s.ledgerPath, sidecarPath: s.sidecarPath, keyDir: s.keyDir, verifyLedgerFn });
    assert.equal(v.exitCode, 1);
    assert.match(v.error, /no checkpoints exist/);
  }

  // 3. Tampered ledger with existing checkpoints -> no new checkpoint.
  {
    const s = setup('zn-ck-tamper-ledger-', 2);
    const before = sidecarLines(s.sidecarPath);
    assert.equal(before.length, 1);
    tamperLedgerRecord(s.ledgerPath, 0);
    ck._resetAutoBackoff();
    assert.ok(log(s.ledgerPath, s.keyDir, s.sidecarPath, 'after tamper'));
    assert.deepEqual(sidecarLines(s.sidecarPath), before);
  }

  // 4. Tampered earlier sidecar line -> no new checkpoint (and the hook path still logs).
  {
    const s = setup('zn-ck-tamper-sidecar-', 2);
    const lines = sidecarLines(s.sidecarPath);
    assert.equal(lines.length, 1);
    const cp = JSON.parse(lines[0]);
    cp.timestamp_utc = cp.timestamp_utc.startsWith('2000') ? '2001-01-01T00:00:00Z' : '2000-01-01T00:00:00Z';
    const tampered = ck.canonicalJson(cp);
    fs.writeFileSync(s.sidecarPath, tampered + '\n', 'utf8');
    ck._resetAutoBackoff();
    const rec = log(s.ledgerPath, s.keyDir, s.sidecarPath, 'after sidecar tamper');
    assert.ok(rec);
    assert.deepEqual(sidecarLines(s.sidecarPath), [tampered]);
    assert.equal(verifyLedgerFn(s.ledgerPath).total, 3);
  }

  // 5. Tampered earlier (not last) sidecar line -> full sidecar verification refuses to sign.
  {
    const s = setup('zn-ck-tamper-sidecar-early-', 2);
    ck._resetAutoBackoff();
    log(s.ledgerPath, s.keyDir, s.sidecarPath, 'second checkpoint');
    const lines = sidecarLines(s.sidecarPath);
    assert.equal(lines.length, 2);
    const cp = JSON.parse(lines[0]);
    cp.timestamp_utc = cp.timestamp_utc.startsWith('2000') ? '2001-01-01T00:00:00Z' : '2000-01-01T00:00:00Z';
    const tampered = [ck.canonicalJson(cp), lines[1]];
    fs.writeFileSync(s.sidecarPath, tampered.join('\n') + '\n', 'utf8');
    ck._resetAutoBackoff();
    assert.ok(log(s.ledgerPath, s.keyDir, s.sidecarPath, 'after early sidecar tamper'));
    assert.deepEqual(sidecarLines(s.sidecarPath), tampered);
  }
  ck._resetAutoBackoff();
});

test('auto-checkpoint never waits for a busy sidecar lock: it skips and a later record retries', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: false });
  if (!backend.available) {
    t.skip('Native node:crypto ML-DSA-65 unavailable');
    return;
  }
  const dir = tempDir(t, 'zn-ck-busy-');
  const ledgerPath = path.join(dir, 'evidence.jsonl');
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
  assert.equal(ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 0);
  const opts = { noStats: true, _plainPreview: true, checkpointIntervalRecords: 1, keyDir, sidecarPath };
  const lockPath = sidecarPath + '.lock';
  fs.writeFileSync(lockPath, 'held by another process', { mode: 0o600 });
  ck._resetAutoBackoff();
  const started = Date.now();
  const rec = evidence.logEvidence({ agent: 'a', action: 'b', verdict: 'allow', payload: 'busy' }, ledgerPath, opts);
  assert.ok(rec);
  assert.ok(Date.now() - started < 2000, 'the hook path waited for the sidecar lock');
  // Only keygen's genesis checkpoint is there.
  assert.equal(fs.readFileSync(sidecarPath, 'utf8').split('\n').filter((l) => l.length > 0).length, 1);
  fs.unlinkSync(lockPath);
  // No back-off after a busy lock: the next record checkpoints.
  evidence.logEvidence({ agent: 'a', action: 'b', verdict: 'allow', payload: 'free' }, ledgerPath, opts);
  const v = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(v.exitCode, 0, v.error);
  assert.equal(v.latest_record_count, 2);
});

test('Windows key ACL: only the current account, SYSTEM and Administrators; fail closed when it cannot be read', (t) => {
  const user = 'S-1-5-21-1111-2222-3333-1001';
  const other = 'S-1-5-21-1111-2222-3333-1002';
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${user})(A;;FA;;;SY)(A;;FA;;;BA)`, user), null);
  assert.equal(ck.sddlOwnerOnlyViolation(`O:${user}G:SYD:PAI(A;;FA;;;${user})(A;;FA;;;SY)`, user), null);
  assert.equal(ck.sddlOwnerOnlyViolation(`O:BAG:SYD:PAI(A;;FA;;;${user})(A;;FR;;;${other})`, user), other);
  // Inherit-only entries do not apply to the object itself; deny entries never grant.
  assert.equal(ck.sddlOwnerOnlyViolation(`D:AI(A;ID;FA;;;${user})(A;OICIIOID;GA;;;CO)(D;;FA;;;WD)`, user), null);
  // A named other account, even read-only, is refused; so are shared groups.
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${user})(A;;FR;;;${other})`, user), other);
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${user})(A;;0x1200a9;;;BU)`, user), 'BU');
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${user})(A;;FR;;;WD)`, user), 'WD');
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${user})(A;;FA;;;AU)`, user), 'AU');
  assert.throws(() => ck.sddlOwnerOnlyViolation('D:NO_ACCESS_CONTROL', user));
  assert.throws(() => ck.sddlOwnerOnlyViolation('O:BAG:SY', user));
  assert.throws(() => ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA)`, user));

  const dir = tempDir(t, 'zn-ck-winacl-');
  const keyFile = path.join(dir, 'k.key');
  fs.writeFileSync(keyFile, 'x', { mode: 0o600 });
  t.after(() => ck._resetWindowsAclTestHooks());
  const goodSddl = `O:${user}G:SYD:PAI(A;;FA;;;${user})(A;;FA;;;SY)(A;;FA;;;BA)`;

  ck._setWindowsAclTestHooks({ platform: 'win32', userSid: () => user, readSddl: () => goodSddl });
  assert.doesNotThrow(() => ck.assertOwnerOnlyAccess(keyFile));

  ck._setWindowsAclTestHooks({ readSddl: () => `${goodSddl.replace('D:PAI', 'D:PAI')}(A;;FR;;;${other})` });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), new RegExp(`grants access to ${other}`));

  ck._setWindowsAclTestHooks({ readSddl: () => { throw new Error('Command failed: icacls.exe (exit code 5)'); } });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /could not be checked/);

  ck._setWindowsAclTestHooks({ readSddl: () => { const e = new Error('spawnSync icacls.exe ETIMEDOUT'); e.code = 'ETIMEDOUT'; throw e; } });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /could not be checked/);

  ck._setWindowsAclTestHooks({ readSddl: () => goodSddl, userSid: () => { throw new Error('whoami failed'); } });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /could not be checked/);

  ck._setWindowsAclTestHooks({ readSddl: () => 'garbage', userSid: () => user });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /could not be parsed/);
  ck._resetWindowsAclTestHooks();
});

const WIN_USER = 'S-1-5-21-1111-2222-3333-1001';
const WIN_OTHER = 'S-1-5-21-1111-2222-3333-1002';
const LOCAL_ADMIN = 'S-1-5-21-1111111111-2222222222-3333333333-500';
const LOCAL_GUEST = 'S-1-5-21-1111111111-2222222222-3333333333-501';
const DOMAIN_ADMIN = 'S-1-5-21-4444444444-5555555555-6666666666-500';
const DOMAIN_GUEST = 'S-1-5-21-4444444444-5555555555-6666666666-501';
const LOCAL_SIDS = { LA: LOCAL_ADMIN, LG: LOCAL_GUEST };

test('Windows key ACL: the key owner must be trusted and a key folder must not inherit', (t) => {
  const dir = tempDir(t, 'zn-ck-winowner-');
  const keyFile = path.join(dir, 'k.key');
  fs.writeFileSync(keyFile, 'x', { mode: 0o600 });
  const keyDir = path.join(dir, 'keys');
  fs.mkdirSync(keyDir, { mode: 0o700 });
  t.after(() => ck._resetWindowsAclTestHooks());
  ck._setWindowsAclTestHooks({ platform: 'win32', userSid: () => WIN_USER });
  const check = (sddl, target, isDir) => {
    ck._setWindowsAclTestHooks({ readSddl: () => sddl });
    ck.assertOwnerOnlyAccess(target, { isDir });
  };
  for (const owner of [WIN_USER, 'SY', 'BA']) check(`O:${owner}G:SYD:PAI(A;;FA;;;${WIN_USER})`, keyFile, false);
  check(`O:${WIN_USER}G:SYD:PAI(A;OICI;FA;;;${WIN_USER})`, keyDir, true);
  // A key file inside a private folder carries inherited entries for trusted accounts: fine.
  check(`O:${WIN_USER}G:SYD:AI(A;ID;FA;;;${WIN_USER})(A;ID;FA;;;SY)`, keyFile, false);
  // Owner is another account (it can rewrite the ACL), a group, or missing from the descriptor.
  for (const ownerPart of [`O:${WIN_OTHER}G:SY`, 'O:BUG:SY', '']) {
    for (const [target, isDir] of [[keyFile, false], [keyDir, true]]) {
      assert.throws(() => check(`${ownerPart}D:PAI(A;;FA;;;${WIN_USER})`, target, isDir), /unsafe Windows ACL/);
    }
  }
  // A key folder that inherits from its parent, or holds an inherited entry, is refused.
  assert.throws(() => check(`O:${WIN_USER}G:SYD:AI(A;OICI;FA;;;${WIN_USER})`, keyDir, true), /inherits permissions/);
  assert.throws(() => check(`O:${WIN_USER}G:SYD:PAI(A;OICIID;FA;;;${WIN_USER})(A;OICI;FA;;;SY)`, keyDir, true), /inherited entry/);
});

test('Windows key ACL: LA and LG are this machine\'s accounts, read from the system, never derived from the account SID', (t) => {
  const sddl = 'O:LAG:SYD:PAI(A;;FA;;;LA)';
  const local = () => LOCAL_SIDS;
  // The machine's built-in Administrator running zn: its own entries are written as LA.
  assert.equal(ck.sddlOwnerOnlyViolation(sddl, LOCAL_ADMIN, local), null);
  assert.equal(ck.sddlOwnerOnlyViolation('D:PAI(A;;FA;;;LG)', LOCAL_GUEST, local), null);
  // A domain account with RID 500 or 501 is not this machine's Administrator or Guest.
  assert.equal(ck.sddlOwnerOnlyViolation(sddl, DOMAIN_ADMIN, local), 'LA');
  assert.equal(ck.sddlOwnerOnlyViolation('D:PAI(A;;FA;;;LG)', DOMAIN_GUEST, local), 'LG');
  // An ordinary account: LA and LG are other accounts.
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${WIN_USER})(A;;FR;;;LA)`, WIN_USER, local), 'LA');
  // The built-in Administrator is not the Guest.
  assert.equal(ck.sddlOwnerOnlyViolation('D:PAI(A;;FA;;;LG)', LOCAL_ADMIN, local), 'LG');
  // Unknown machine SIDs (no lookup, no answer, a failure, odd SIDs): fail closed.
  const broken = () => { throw new Error('no PowerShell'); };
  for (const l of [undefined, () => null, broken, () => ({ LA: DOMAIN_ADMIN, LG: DOMAIN_GUEST }), () => ({ LA: LOCAL_GUEST, LG: LOCAL_ADMIN })]) {
    assert.equal(ck.sddlOwnerOnlyViolation(sddl, LOCAL_ADMIN, l), 'LA');
  }
  // Read once per check, and only when the account's RID could match.
  const calls = [];
  const counted = () => { calls.push(1); return LOCAL_SIDS; };
  assert.equal(ck.sddlOwnerOnlyViolation(`D:PAI(A;;FA;;;${WIN_USER})(A;;FR;;;LA)(A;;FR;;;LG)`, WIN_USER, counted), 'LA');
  assert.deepEqual(calls, []);
  assert.equal(ck.sddlOwnerOnlyViolation('D:PAI(A;;FA;;;LA)(A;;FA;;;LA)(A;;FA;;;SY)', LOCAL_ADMIN, counted), null);
  assert.deepEqual(calls, [1]);

  // The whole key check: owner and entries resolved through the same lookup.
  const dir = tempDir(t, 'zn-ck-winla-');
  const keyFile = path.join(dir, 'k.key');
  fs.writeFileSync(keyFile, 'x', { mode: 0o600 });
  const keyDir = path.join(dir, 'keys');
  fs.mkdirSync(keyDir, { mode: 0o700 });
  t.after(() => ck._resetWindowsAclTestHooks());
  let reads = 0;
  ck._setWindowsAclTestHooks({ platform: 'win32', userSid: () => LOCAL_ADMIN, readSddl: () => sddl, localSids: () => { reads += 1; return LOCAL_SIDS; } });
  assert.doesNotThrow(() => ck.assertOwnerOnlyAccess(keyFile));
  assert.doesNotThrow(() => ck.assertOwnerOnlyAccess(keyDir, { isDir: true }));
  assert.equal(reads, 2); // once per checked path
  ck._setWindowsAclTestHooks({ userSid: () => DOMAIN_ADMIN });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /grants access to LA/);
  ck._setWindowsAclTestHooks({ userSid: () => LOCAL_ADMIN, readSddl: () => `O:LAG:SYD:PAI(A;;FA;;;${LOCAL_ADMIN})` });
  assert.doesNotThrow(() => ck.assertOwnerOnlyAccess(keyFile));
  ck._setWindowsAclTestHooks({ localSids: () => null });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /unsafe Windows ACL \(owner is LA\)/);
  ck._setWindowsAclTestHooks({ localSids: () => { throw new Error('PowerShell missing'); } });
  assert.throws(() => ck.assertOwnerOnlyAccess(keyFile), /owner is LA/);
});

test('Windows key ACL: the account SID, the ACL and the machine accounts come from the system PowerShell, not SystemRoot', (t) => {
  const winacl = require('../lib/vault/winacl');
  // The real readers go through lib/vault/winacl.js, whose PowerShell comes from the kernel link.
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'evidence_checkpoints.js'), 'utf8');
  assert.doesNotMatch(src, /icacls|whoami|process\.env\.SystemRoot/);
  // The machine accounts: one .NET call, validated, and refused when odd.
  const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const tools = (stdout, status = 0) => ({ powershell: PS, run: (file, args) => { assert.equal(file, PS); assert.match(args[args.length - 1], /RawSecurityDescriptor\]::new\('O:LAG:LG'\)/); return { status, stdout, stderr: '' }; } });
  assert.deepEqual(winacl.readLocalAccountSids(tools(`${LOCAL_ADMIN.toLowerCase()} ${LOCAL_GUEST}\r\n`)), LOCAL_SIDS);
  for (const [out, status] of [[`${LOCAL_GUEST} ${LOCAL_ADMIN}`, 0], [LOCAL_ADMIN, 0], ['', 0], [`${LOCAL_ADMIN} ${LOCAL_GUEST}`, 1], [`S-1-5-32-544 ${LOCAL_GUEST}`, 0], [`${LOCAL_ADMIN} ${LOCAL_GUEST} x`, 0]]) {
    assert.equal(winacl.readLocalAccountSids(tools(out, status)), null, out);
  }
  assert.equal(winacl.readLocalAccountSids({ powershell: null, run: () => assert.fail('no run') }), null);
  t.after(() => winacl._forget());
});

test('real Windows: this machine\'s Administrator and Guest are resolved by the system', { skip: process.platform !== 'win32' }, () => {
  const winacl = require('../lib/vault/winacl');
  winacl._forget();
  const tools = winacl.realTools();
  const sids = winacl.readLocalAccountSids(tools);
  assert.ok(sids, 'the SDDL parser did not resolve LA and LG');
  assert.match(sids.LA, /^S-1-5-21-\d+-\d+-\d+-500$/);
  assert.match(sids.LG, /^S-1-5-21-\d+-\d+-\d+-501$/);
  assert.equal(sids.LA.replace(/-500$/, ''), sids.LG.replace(/-501$/, '')); // one machine domain
  const me = winacl.currentUserSidText(tools);
  // The real lookup, through the checkpoint check: LA is trusted only when this account is it.
  const v = ck.sddlOwnerOnlyViolation('O:LAG:SYD:PAI(A;;FA;;;LA)', me, () => winacl.readLocalAccountSids(tools));
  assert.equal(v, me.toUpperCase() === sids.LA ? null : 'LA');
});

test('Windows keygen and rotation: owner-only ACL set and checked before keys are kept; refusal removes what was written', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: false });
  if (!backend.available) {
    t.skip('Native node:crypto ML-DSA-65 unavailable');
    return;
  }
  const user = 'S-1-5-21-1111-2222-3333-1001';
  const goodSddl = `O:${user}G:SYD:PAI(A;OICI;FA;;;${user})`;
  const inheritedPermissive = `O:${user}G:SYD:AI(A;ID;FA;;;${user})(A;OICIID;0x1200a9;;;BU)`;
  const verifyLedgerFn = evidence.verifyEvidenceLedger;
  const keyFiles = (keyDir) => (fs.existsSync(keyDir) ? fs.readdirSync(keyDir).filter((f) => /\.(key|pub)$/.test(f)) : []);
  t.after(() => ck._resetWindowsAclTestHooks());
  const setup = (prefix, records = 0) => {
    const dir = tempDir(t, prefix);
    const ledgerPath = records > 0 ? makeLedger(dir, records) : path.join(dir, 'evidence.jsonl');
    return { dir, ledgerPath, keyDir: path.join(dir, 'keys'), sidecarPath: path.join(dir, ck.SIDECAR_NAME) };
  };

  // 1. A permissive inherited ACL that icacls did not fix -> refused, nothing kept.
  {
    const s = setup('zn-ck-win-inherit-');
    const calls = [];
    ck._setWindowsAclTestHooks({
      platform: 'win32',
      userSid: () => user,
      setDirAcl: (p, sid) => { calls.push([p, sid]); },
      readSddl: () => inheritedPermissive,
    });
    const kg = ck.keygen({ ledgerPath: s.ledgerPath, keyDir: s.keyDir, sidecarPath: s.sidecarPath, verifyLedgerFn });
    assert.equal(kg.exitCode, 1);
    assert.match(kg.error, /grants access to BU/);
    assert.deepEqual(calls, [[s.keyDir, user]]);
    assert.deepEqual(keyFiles(s.keyDir), []);
    assert.equal(fs.existsSync(s.sidecarPath), false);
    ck._resetWindowsAclTestHooks();
  }

  // 2. icacls fails -> refused before any key is written.
  {
    const s = setup('zn-ck-win-icacls-fail-');
    ck._setWindowsAclTestHooks({
      platform: 'win32',
      userSid: () => user,
      setDirAcl: () => { throw new Error('Command failed: icacls.exe (exit code 5)'); },
      readSddl: () => goodSddl,
    });
    const kg = ck.keygen({ ledgerPath: s.ledgerPath, keyDir: s.keyDir, sidecarPath: s.sidecarPath, verifyLedgerFn });
    assert.equal(kg.exitCode, 1);
    assert.match(kg.error, /owner-only Windows ACL could not be set/);
    assert.deepEqual(keyFiles(s.keyDir), []);
    ck._resetWindowsAclTestHooks();
  }

  // 3. Folder ACL fine but a private key file ends up readable by others -> every written file removed.
  {
    const s = setup('zn-ck-win-file-acl-');
    ck._setWindowsAclTestHooks({
      platform: 'win32',
      userSid: () => user,
      setDirAcl: () => {},
      readSddl: (p) => (p.endsWith('.key') ? inheritedPermissive : goodSddl),
    });
    const kg = ck.keygen({ ledgerPath: s.ledgerPath, keyDir: s.keyDir, sidecarPath: s.sidecarPath, verifyLedgerFn });
    assert.equal(kg.exitCode, 1);
    assert.match(kg.error, /private key with a Windows ACL that grants access to BU/);
    assert.deepEqual(keyFiles(s.keyDir), []);
    ck._resetWindowsAclTestHooks();
  }

  // 4. icacls replaces the inherited ACL -> keys kept, genesis checkpoint signed.
  {
    const s = setup('zn-ck-win-ok-', 2);
    let applied = false;
    ck._setWindowsAclTestHooks({
      platform: 'win32',
      userSid: () => user,
      setDirAcl: () => { applied = true; },
      readSddl: (p) => (applied && !p.includes('pending-') ? goodSddl : inheritedPermissive),
    });
    const kg = ck.keygen({ ledgerPath: s.ledgerPath, keyDir: s.keyDir, sidecarPath: s.sidecarPath, verifyLedgerFn });
    assert.equal(kg.exitCode, 0, kg.error);
    assert.equal(kg.initial_checkpoint.record_count, 2);
    assert.equal(keyFiles(s.keyDir).length, 4);

    // 5. Rotation: a new pending private key with a permissive ACL -> aborted, pending files
    //    removed, active keys and checkpoints untouched.
    const sidecarBefore = fs.readFileSync(s.sidecarPath, 'utf8');
    const filesBefore = keyFiles(s.keyDir).sort();
    const rot = ck.rotateKeys({ ledgerPath: s.ledgerPath, keyDir: s.keyDir, sidecarPath: s.sidecarPath, verifyLedgerFn });
    assert.equal(rot.exitCode, 1);
    assert.match(rot.error, /Key rotation aborted/);
    assert.deepEqual(keyFiles(s.keyDir).sort(), filesBefore);
    assert.equal(fs.readFileSync(s.sidecarPath, 'utf8'), sidecarBefore);
    ck._resetWindowsAclTestHooks();
  }
});

test('OpenSSL trust: only binaries ordinary accounts cannot change; a planted openssl never verifies', (t) => {
  // Windows rules, checked with mocked access lists.
  const progFiles = 'D:PAI(A;;FA;;;S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464)(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)(A;OICIIO;GA;;;CO)(A;;0x1200a9;;;S-1-15-2-1)';
  assert.equal(ck.sddlWriteByUntrustedPrincipal(progFiles, { isDir: false }), null);
  assert.equal(ck.sddlWriteByUntrustedPrincipal(progFiles, { isDir: true }), null);
  assert.equal(ck.sddlWriteByUntrustedPrincipal('D:PAI(A;;FA;;;SY)(A;;0x1301bf;;;BU)', { isDir: false }), 'BU');
  assert.equal(ck.sddlWriteByUntrustedPrincipal('D:PAI(A;;FA;;;SY)(A;;FA;;;S-1-5-21-1-2-3-1001)', { isDir: false }), 'S-1-5-21-1-2-3-1001');
  assert.equal(ck.sddlWriteByUntrustedPrincipal('D:PAI(A;;FA;;;SY)(A;;0x4;;;AU)', { isDir: true }), null); // create folders only
  assert.equal(ck.sddlWriteByUntrustedPrincipal('D:PAI(A;;FA;;;SY)(A;;DT;;;AU)', { isDir: true }), 'AU');
  assert.equal(ck.sddlWriteByUntrustedPrincipal('D:PAI(A;;FA;;;SY)(A;;ZZ;;;BU)', { isDir: false }), 'BU'); // unknown right = worst case
  t.after(() => ck._resetWindowsAclTestHooks());
  ck._setWindowsAclTestHooks({ platform: 'win32', readSddl: () => progFiles });
  assert.equal(ck.isTrustedOpensslBinary('C:\\Tools\\openssl.cmd'), false);
  assert.equal(ck.isTrustedOpensslBinary('C:\\Tools\\openssl.bat'), false);
  assert.equal(ck.isTrustedOpensslBinary('openssl.exe'), false);
  ck._resetWindowsAclTestHooks();

  if (process.platform === 'win32') return; // POSIX ownership rules below
  const dir = tempDir(t, 'zn-ck-fakessl-');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { mode: 0o700 });
  const fake = path.join(binDir, 'openssl');
  // A fake verifier that claims ML-DSA-65 support and accepts every signature.
  fs.writeFileSync(fake, '#!/bin/sh\necho ML-DSA-65\nexit 0\n', { mode: 0o755 });
  assert.equal(ck.isTrustedOpensslBinary(fake), false);
  assert.equal(ck.isTrustedOpensslBinary('openssl'), false);

  const saved = { PATH: process.env.PATH, ZN_OPENSSL_BIN: process.env.ZN_OPENSSL_BIN, ZN_TEST_FORCE_OPENSSL: process.env.ZN_TEST_FORCE_OPENSSL };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    ck._resetBackendCache();
  });

  // A signed ledger with one flipped signature bit.
  const nativeOk = ck.probeBackend({ allowSubprocess: false }).available;
  let ledgerPath;
  let keyDir;
  let sidecarPath;
  if (nativeOk) {
    ledgerPath = makeLedger(dir, 2);
    keyDir = path.join(dir, 'keys');
    sidecarPath = path.join(dir, ck.SIDECAR_NAME);
    assert.equal(ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 0);
    const cp = JSON.parse(fs.readFileSync(sidecarPath, 'utf8').trim());
    cp.signatures.ml_dsa_65 = flipFirstBitB64(cp.signatures.ml_dsa_65);
    fs.writeFileSync(sidecarPath, ck.canonicalJson(cp) + '\n', 'utf8');
  }

  process.env.ZN_TEST_FORCE_OPENSSL = '1';
  // 1. Planted earlier on PATH: never chosen.
  delete process.env.ZN_OPENSSL_BIN;
  process.env.PATH = binDir + path.delimiter + (saved.PATH || '');
  ck._resetBackendCache();
  const b1 = ck.probeBackend({ allowSubprocess: true });
  assert.notEqual(b1.openssl, fake);
  if (nativeOk) {
    const v = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
    assert.notEqual(v.exitCode, 0);
  }
  // 2. Named by ZN_OPENSSL_BIN: refused, so no verifier at all (exit 3), never a pass.
  process.env.ZN_OPENSSL_BIN = fake;
  ck._resetBackendCache();
  const b2 = ck.probeBackend({ allowSubprocess: true });
  assert.equal(b2.available, false);
  if (nativeOk) {
    const v = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
    assert.equal(v.exitCode, 3);
  }
});

/* ---------------- 7. CLI End-to-End Smoke (ZN_HOME in scratch) ---------------- */

test('CLI end-to-end: keygen, checkpoint --print, --verify --anchor --expect-key, pack --out/--check', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: true });
  if (!backend.available) {
    t.skip('ML-DSA-65 backend unavailable');
    return;
  }
  const home = tempDir(t, 'zn-ck-cli-');
  const ledgerPath = makeLedger(home, 2);
  assert.ok(fs.existsSync(ledgerPath));

  const kg = runCli(['evidence', 'keygen'], { ZN_HOME: home });
  assert.equal(kg.status, 0, kg.stderr);
  const fpMatch = kg.stdout.match(/Key Fingerprint\s*:\s*([0-9a-f]{64})/);
  assert.ok(fpMatch, kg.stdout);
  const fp = fpMatch[1];

  const pr = runCli(['evidence', 'checkpoint', '--print'], { ZN_HOME: home });
  assert.equal(pr.status, 0, pr.stderr);
  const anchorFile = path.join(home, 'offhost-anchor.jsonl');
  fs.writeFileSync(anchorFile, pr.stdout, 'utf8');

  const ver = runCli(['evidence', '--verify', '--require-checkpoints', '--anchor', anchorFile, '--expect-key', fp], { ZN_HOME: home });
  assert.equal(ver.status, 0, ver.stderr);
  assert.match(ver.stdout, /Checkpoints\s*:\s*1 verified/);

  const packDir = path.join(home, 'pack');
  const pk = runCli(['evidence', 'pack', '--out', packDir], { ZN_HOME: home });
  assert.equal(pk.status, 0, pk.stderr);
  assert.match(pk.stdout, /Signed with hybrid Ed25519 \+ ML-DSA-65/);

  const chk = runCli(['evidence', 'pack', '--check', packDir, '--require-signature', '--expect-key', fp], { ZN_HOME: home });
  assert.equal(chk.status, 0, chk.stderr);
  assert.match(chk.stdout, /SIGNED \(trusted key/);

  // Forced OpenSSL mode cross-verification in Node
  const verOpenssl = runCli(['evidence', '--verify', '--require-checkpoints', '--anchor', anchorFile], { ZN_HOME: home, ZN_TEST_FORCE_OPENSSL: '1' });
  assert.equal(verOpenssl.status, 0, verOpenssl.stderr);
});

test('hardening: non-LF valid JSON tail, tampered earlier sidecar refused by checkpoint, and owner-only key permissions', (t) => {
  const backend = ck.probeBackend({ allowSubprocess: true });
  if (!backend.available) {
    t.skip('ML-DSA-65 backend unavailable');
    return;
  }
  const dir = tempDir(t, 'zn-ck-hard-');
  const ledgerPath = makeLedger(dir, 3);
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
  assert.equal(ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 0);

  // 1. Valid JSON tail missing LF must be classified as truncated_tail and refused by createCheckpoint
  const origSidecar = fs.readFileSync(sidecarPath, 'utf8');
  fs.writeFileSync(sidecarPath, origSidecar.trimEnd(), 'utf8');
  const vNoLf = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(vNoLf.exitCode, 1);
  assert.equal(vNoLf.truncated_tail, true);
  assert.equal(ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 1);
  fs.writeFileSync(sidecarPath, origSidecar, 'utf8');

  // 2. Append a second checkpoint, tamper the FIRST checkpoint's signature -> createCheckpoint must refuse
  evidence.logEvidence({ agent: 'a', action: 'b', verdict: 'allow', payload: 'extra' }, ledgerPath, { noStats: true, noAutoCheckpoint: true, _plainPreview: true });
  assert.equal(ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 0);
  const lines = fs.readFileSync(sidecarPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const firstObj = JSON.parse(lines[0]);
  const tamperedFirst = { ...firstObj, signatures: { ...firstObj.signatures, ed25519: flipFirstBitB64(firstObj.signatures.ed25519) } };
  fs.writeFileSync(sidecarPath, [ck.canonicalJson(tamperedFirst), lines[1]].join('\n') + '\n', 'utf8');
  const ckRefused = ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger });
  assert.equal(ckRefused.exitCode, 1);
  assert.equal(fs.readFileSync(sidecarPath, 'utf8').trim().split('\n').length, 2);
  fs.writeFileSync(sidecarPath, lines.join('\n') + '\n', 'utf8');

  // 3. Loosened private key or key directory permissions must be refused before signing (POSIX)
  if (process.platform !== 'win32') {
    const edPriv = path.join(keyDir, ck.KEY_FILES.edPriv);
    fs.chmodSync(edPriv, 0o644);
    try {
      assert.throws(() => ck.loadVerifiedActiveKeyPair(keyDir, backend), /overly permissive/);
      assert.equal(ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn: evidence.verifyEvidenceLedger }).exitCode, 1);
    } finally {
      fs.chmodSync(edPriv, 0o600);
    }
    fs.chmodSync(keyDir, 0o755);
    try {
      assert.throws(() => ck.loadVerifiedActiveKeyPair(keyDir, backend), /overly permissive/);
    } finally {
      fs.chmodSync(keyDir, 0o700);
    }
  }
});
