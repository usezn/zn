'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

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
    tipRecordHash: evidence.verifyEvidenceLedger(ledgerPath).tip_record_hash,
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

  // Tamper manifest.json after signing -> fails
  const sigPath = path.join(packDir, ck.PACK_SIG_NAME);
  const origSig = fs.readFileSync(sigPath, 'utf8');
  const sigObj = JSON.parse(origSig);
  const badSig = { ...sigObj, signatures: { ...sigObj.signatures, ml_dsa_65: flipFirstBitB64(sigObj.signatures.ml_dsa_65) } };
  fs.writeFileSync(sigPath, ck.canonicalJson(badSig) + '\n', 'utf8');
  const chkTamper = evidence.checkEvidencePack(packDir, { keyDir });
  assert.equal(chkTamper.ok, false);
  assert.equal(chkTamper.exitCode, 1);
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
  assert.equal(vAuto.verified_count, 1);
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
