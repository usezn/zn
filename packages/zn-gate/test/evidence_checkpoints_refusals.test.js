'use strict';
/* Refusal paths of lib/evidence_checkpoints.js. Every test feeds a damaged, forged or unusable input
   and asserts the exact refusal and that nothing was written or accepted. All data is fictitious, all
   keys are generated here, everything lives in temporary folders. Tests that need ML-DSA-65 are skipped
   when no backend is available. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { tempDir } = require('./helpers/tmp');
const evidence = require('../lib/evidence');
const ck = require('../lib/evidence_checkpoints');

const VEC = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'checkpoint-vectors.json'), 'utf8'));
const backend = ck.probeBackend({ allowSubprocess: true });
const skip = backend.available ? false : 'ML-DSA-65 backend unavailable';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

const HEX_A = 'ab'.repeat(32);
const HEX_B = 'cd'.repeat(32);
const BODY_KEYS = [
  'algorithm', 'key_fingerprint', 'key_id', 'kind', 'next_key_fingerprint',
  'prev_checkpoint_hash', 'record_count', 'timestamp_utc', 'tip_record_hash', 'version',
];

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/* ---------------- Checkpoint line parser ---------------- */

function ckObj() {
  return JSON.parse(VEC.checkpoint.canonical_line);
}

// Plain JSON.stringify on purpose: the parser must refuse these on their content, before it gets to the
// byte-for-byte canonical comparison.
function refuseCkLine(mutate, expected) {
  const o = ckObj();
  mutate(o);
  const r = ck.parseAndValidateCheckpointLine(JSON.stringify(o));
  assert.equal(r.ok, false);
  assert.equal(r.error, expected);
}

test('control: the shared vector checkpoint line parses', () => {
  assert.equal(ck.parseAndValidateCheckpointLine(VEC.checkpoint.canonical_line).ok, true);
});

test('checkpoint parser refuses a line that is not JSON, and one with extra or missing keys', () => {
  const bad = ck.parseAndValidateCheckpointLine('{"version":1');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^Invalid checkpoint JSON: /);
  const empty = ck.parseAndValidateCheckpointLine('');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /^Invalid checkpoint JSON: /);
  refuseCkLine((o) => { o.extra = 1; }, 'Checkpoint has unexpected or missing top-level keys');
  refuseCkLine((o) => { delete o.tip_record_hash; }, 'Checkpoint has unexpected or missing top-level keys');
});

test('checkpoint parser refuses a bad version, kind, algorithm and fingerprint', () => {
  refuseCkLine((o) => { o.version = 2; }, 'Unsupported checkpoint version');
  refuseCkLine((o) => { o.version = '1'; }, 'Unsupported checkpoint version');
  refuseCkLine((o) => { o.kind = 'pack-checkpoint'; }, 'Invalid checkpoint kind');
  refuseCkLine((o) => { o.algorithm = 'ed25519'; }, 'Unsupported algorithm: ed25519');
  refuseCkLine((o) => { o.key_fingerprint = 'XYZ'; }, 'Invalid key_fingerprint');
  refuseCkLine((o) => { o.key_fingerprint = HEX_A.toUpperCase(); }, 'Invalid key_fingerprint');
  refuseCkLine((o) => { o.key_fingerprint = 7; }, 'Invalid key_fingerprint');
  refuseCkLine((o) => { o.key_id = 'znck_00000000000000000000000000000000'; }, 'key_id does not match key_fingerprint');
});

test('checkpoint parser refuses a bad next key, previous hash, record count, timestamp and tip', () => {
  refuseCkLine((o) => { o.next_key_fingerprint = 'nope'; }, 'Invalid next_key_fingerprint');
  refuseCkLine((o) => { o.next_key_fingerprint = o.key_fingerprint; }, 'Invalid next_key_fingerprint');
  refuseCkLine((o) => { o.prev_checkpoint_hash = 'abc'; }, 'Invalid prev_checkpoint_hash');
  refuseCkLine((o) => { o.record_count = -1; }, 'Invalid record_count');
  refuseCkLine((o) => { o.record_count = 1.5; }, 'Invalid record_count');
  refuseCkLine((o) => { o.record_count = '42'; }, 'Invalid record_count');
  refuseCkLine((o) => { o.record_count = ck.MAX_SAFE_INT + 1; }, 'Invalid record_count');
  refuseCkLine((o) => { o.timestamp_utc = '2026-02-30T00:00:00Z'; }, 'Invalid timestamp_utc');
  refuseCkLine((o) => { o.timestamp_utc = '2026-12-10 07:00:00'; }, 'Invalid timestamp_utc');
  refuseCkLine((o) => { o.tip_record_hash = 'aa'; }, 'Invalid tip_record_hash');
  refuseCkLine((o) => { o.checkpoint_hash = 'aa'; }, 'Invalid checkpoint_hash');
});

test('checkpoint parser refuses a record_count 0 line that is not a clean genesis checkpoint', () => {
  const expected = 'Invalid genesis checkpoint (record_count 0)';
  refuseCkLine((o) => { o.record_count = 0; }, expected); // tip is not the empty-ledger tip
  refuseCkLine((o) => { o.record_count = 0; o.tip_record_hash = ck.GENESIS_HASH; o.prev_checkpoint_hash = HEX_A; }, expected); // prev is not genesis
  refuseCkLine((o) => {
    o.record_count = 0; o.tip_record_hash = ck.GENESIS_HASH; o.prev_checkpoint_hash = ck.GENESIS_HASH;
    o.next_key_fingerprint = HEX_A; // a key handoff is not allowed on a genesis line
  }, expected);
});

test('checkpoint parser refuses a bad signatures object and non-canonical signature encodings', () => {
  refuseCkLine((o) => { delete o.signatures.ml_dsa_65; }, 'Invalid signatures object');
  refuseCkLine((o) => { o.signatures.extra = 'x'; }, 'Invalid signatures object');
  refuseCkLine((o) => { o.signatures = 'sig'; }, 'Invalid signatures object');
  refuseCkLine((o) => { o.signatures.ed25519 = 'AAAA'; }, 'Invalid or non-canonical Ed25519 signature base64');
  refuseCkLine((o) => { o.signatures.ed25519 = 12; }, 'Invalid or non-canonical Ed25519 signature base64');
  refuseCkLine((o) => { o.signatures.ml_dsa_65 = 'AAAA'; }, 'Invalid or non-canonical ML-DSA-65 signature base64');
  refuseCkLine((o) => { o.signatures.ml_dsa_65 = o.signatures.ml_dsa_65.replace(/=*$/, '') + '!'; }, 'Invalid or non-canonical ML-DSA-65 signature base64');
});

test('checkpoint parser refuses a line that is valid but not byte-for-byte canonical, or whose hash does not match', () => {
  const line = VEC.checkpoint.canonical_line;
  const spaced = ck.parseAndValidateCheckpointLine(line.replace('"kind":', '"kind": '));
  assert.deepEqual(spaced, { ok: false, error: 'Checkpoint line is not byte-for-byte canonical JSON' });
  const o = ckObj();
  o.checkpoint_hash = HEX_A;
  const mismatch = ck.parseAndValidateCheckpointLine(ck.canonicalJson(o));
  assert.deepEqual(mismatch, { ok: false, error: 'checkpoint_hash does not match signing_input SHA-256' });
});

/* ---------------- Pack signature parser ---------------- */

function packObj() {
  return JSON.parse(VEC.pack_sig.canonical_line);
}

function refusePack(mutate, expected) {
  const o = packObj();
  mutate(o);
  const r = ck.parseAndValidatePackSig(JSON.stringify(o) + '\n');
  assert.equal(r.ok, false);
  assert.equal(r.error, expected);
}

test('control: the shared vector pack signature parses', () => {
  assert.equal(ck.parseAndValidatePackSig(VEC.pack_sig.canonical_line + '\n').ok, true);
  assert.equal(ck.parseAndValidatePackSig(VEC.pack_sig.canonical_line).ok, true);
});

test('pack signature parser refuses multi-line input, invalid JSON and wrong top-level keys', () => {
  const line = VEC.pack_sig.canonical_line;
  assert.deepEqual(ck.parseAndValidatePackSig(line + '\n\n'), { ok: false, error: 'checkpoint.sig.json must be a single canonical JSON line' });
  assert.deepEqual(ck.parseAndValidatePackSig(line + '\r\n'), { ok: false, error: 'checkpoint.sig.json must be a single canonical JSON line' });
  assert.deepEqual(ck.parseAndValidatePackSig(line.slice(0, 120) + '\n').ok, false);
  assert.match(ck.parseAndValidatePackSig(line.slice(0, 120) + '\n').error, /^Invalid checkpoint\.sig\.json: /);
  refusePack((o) => { o.extra = 1; }, 'checkpoint.sig.json has unexpected or missing top-level keys');
  refusePack((o) => { delete o.manifest_sha256; }, 'checkpoint.sig.json has unexpected or missing top-level keys');
});

test('pack signature parser refuses a bad version, kind and algorithm', () => {
  refusePack((o) => { o.version = 2; }, 'Unsupported pack signature version');
  refusePack((o) => { o.kind = 'ledger-checkpoint'; }, 'Invalid pack signature kind');
  refusePack((o) => { o.algorithm = 'ml-dsa-65'; }, 'Unsupported algorithm: ml-dsa-65');
});

test('pack signature parser refuses a bad chain_records and chain tip', () => {
  refusePack((o) => { o.chain_records = -1; }, 'Invalid chain_records');
  refusePack((o) => { o.chain_records = 2.5; }, 'Invalid chain_records');
  refusePack((o) => { o.chain_records = '3'; }, 'Invalid chain_records');
  refusePack((o) => { o.chain_records = ck.MAX_SAFE_INT + 1; }, 'Invalid chain_records');
  refusePack((o) => { o.chain_records = 0; o.chain_tip_record_hash = HEX_A; }, 'chain_tip_record_hash must be null when chain_records is 0');
  refusePack((o) => { o.chain_records = 3; o.chain_tip_record_hash = null; }, 'Invalid chain_tip_record_hash');
  refusePack((o) => { o.chain_records = 3; o.chain_tip_record_hash = 'abc'; }, 'Invalid chain_tip_record_hash');
});

test('pack signature parser refuses a bad key id, manifest hash and signing time', () => {
  refusePack((o) => { o.key_fingerprint = 'abc'; }, 'Invalid key_fingerprint');
  refusePack((o) => { o.key_id = 'znck_00000000000000000000000000000000'; }, 'key_id does not match key_fingerprint');
  refusePack((o) => { o.manifest_sha256 = 'abc'; }, 'Invalid manifest_sha256');
  refusePack((o) => { o.manifest_sha256 = 5; }, 'Invalid manifest_sha256');
  refusePack((o) => { o.signed_at_utc = '2026-13-01T00:00:00Z'; }, 'Invalid signed_at_utc');
});

test('pack signature parser refuses bad public keys, including a key set that does not hash to the fingerprint', () => {
  refusePack((o) => { delete o.public_keys.ml_dsa_65_spki_pem; }, 'Invalid public_keys object');
  refusePack((o) => { o.public_keys.extra = 'x'; }, 'Invalid public_keys object');
  refusePack((o) => { o.public_keys.ed25519_spki_pem = o.public_keys.ed25519_spki_pem.replace(/\n/g, '\r\n'); }, 'Invalid or non-canonical ed25519_spki_pem');
  refusePack((o) => { o.public_keys.ml_dsa_65_spki_pem = 'not a pem'; }, 'Invalid or non-canonical ml_dsa_65_spki_pem');
  // A different fingerprint (with its matching key id) than the one the embedded keys hash to.
  refusePack((o) => { o.key_fingerprint = HEX_A; o.key_id = ck.keyIdFromFingerprint(HEX_A); }, 'public_keys do not hash to key_fingerprint');
});

test('pack signature parser refuses bad signatures and a line that is not byte-for-byte canonical', () => {
  refusePack((o) => { delete o.signatures.ed25519; }, 'Invalid signatures object');
  refusePack((o) => { o.signatures.ed25519 = 'AAAA'; }, 'Invalid or non-canonical Ed25519 signature base64');
  refusePack((o) => { o.signatures.ml_dsa_65 = 'AAAA'; }, 'Invalid or non-canonical ML-DSA-65 signature base64');
  const spaced = ck.parseAndValidatePackSig(VEC.pack_sig.canonical_line.replace('"kind":', '"kind": ') + '\n');
  assert.deepEqual(spaced, { ok: false, error: 'checkpoint.sig.json is not byte-for-byte canonical JSON' });
});

/* ---------------- Fixtures that need real keys ---------------- */

function makeLedger(dir, count) {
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

function addRecords(ledgerPath, n, tag = 'more') {
  for (let i = 0; i < n; i++) {
    evidence.logEvidence(
      { agent: 'test-agent', action: 'tool_call', verdict: 'allow', payload: `${tag}-${i}` },
      ledgerPath,
      { noStats: true, noAutoCheckpoint: true, _plainPreview: true },
    );
  }
}

// A ledger of 3 records, a key pair, a first checkpoint (3 records) and a second one (5 records).
function chainFixture(t) {
  const dir = tempDir(t, 'zn-ckref-');
  const ledgerPath = makeLedger(dir, 3);
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
  const verifyLedgerFn = evidence.verifyEvidenceLedger;
  const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn });
  assert.equal(kg.exitCode, 0, kg.error);
  addRecords(ledgerPath, 2);
  const c2 = ck.createCheckpoint({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn });
  assert.equal(c2.exitCode, 0, c2.error);
  const lines = fs.readFileSync(sidecarPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const verify = (extra = {}) => ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn, ...extra });
  return { dir, ledgerPath, keyDir, sidecarPath, verifyLedgerFn, kg, c2, lines, verify };
}

// Changes fields of a signed checkpoint line and recomputes checkpoint_hash, so the line passes the
// parser. The signatures are kept, so they no longer match: the checks that run before the signature
// check are what must refuse it.
function forge(line, changes) {
  const o = { ...JSON.parse(line), ...changes };
  const body = {};
  for (const k of BODY_KEYS) body[k] = o[k];
  o.checkpoint_hash = sha256Hex(ck.checkpointSigningInput(body));
  return ck.canonicalJson(o);
}

function writeSidecar(fx, lines, raw = null) {
  fs.writeFileSync(fx.sidecarPath, raw !== null ? raw : lines.join('\n') + '\n');
}

// The checks must refuse, both when verifying and when a new checkpoint would be signed on top of the
// sidecar; neither may change any file.
function assertRefusedAndUntouched(fx, expected) {
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);
  const ledgerBefore = fs.readFileSync(fx.ledgerPath);
  const v = fx.verify();
  assert.equal(v.exitCode, 1);
  assert.equal(v.error, expected);
  assert.equal(v.hasCheckpoints, undefined);
  const c = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(c.exitCode, 1);
  assert.equal(c.error, `Cannot checkpoint: existing checkpoints failed verification (${expected}).`);
  assert.equal(c.checkpoint, undefined);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
  assert.ok(fs.readFileSync(fx.ledgerPath).equals(ledgerBefore));
}

/* ---------------- Chain walk ---------------- */

test('chain walk refuses a broken previous-hash link', { skip }, (t) => {
  const fx = chainFixture(t);
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { prev_checkpoint_hash: HEX_A })]);
  assertRefusedAndUntouched(fx, 'Checkpoint line 2: broken prev_checkpoint_hash chain');
});

test('chain walk refuses a record_count that goes backwards', { skip }, (t) => {
  const fx = chainFixture(t);
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { record_count: 2 })]);
  assertRefusedAndUntouched(fx, 'Checkpoint line 2: record_count (2) decreased below previous (3)');
});

test('chain walk refuses the same record_count with a different tip hash', { skip }, (t) => {
  const fx = chainFixture(t);
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { record_count: 3, tip_record_hash: HEX_B })]);
  assertRefusedAndUntouched(fx, 'Checkpoint line 2: same record_count (3) with different tip_record_hash');
});

test('chain walk refuses a record_count beyond the ledger, and a tip that is not the ledger record', { skip }, (t) => {
  const fx = chainFixture(t);
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { record_count: 6 })]);
  assertRefusedAndUntouched(fx, 'Checkpoint line 2: record_count (6) exceeds ledger total (5)');
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { record_count: 4, tip_record_hash: HEX_B })]);
  assertRefusedAndUntouched(fx, 'Checkpoint line 2: tip_record_hash does not match ledger record #4');
});

test('chain walk refuses a checkpoint signed by an unknown key', { skip }, (t) => {
  const fx = chainFixture(t);
  const fp = sha256Hex('fictitious key');
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { key_fingerprint: fp, key_id: ck.keyIdFromFingerprint(fp) })]);
  assertRefusedAndUntouched(fx, `Checkpoint line 2: unknown signing key fingerprint ${fp}`);
});

test('chain walk refuses a hybrid signature that does not match, in either algorithm', { skip }, (t) => {
  const fx = chainFixture(t);
  writeSidecar(fx, [fx.lines[0], forge(fx.lines[1], { timestamp_utc: '2026-12-19T00:00:00Z' })]);
  assertRefusedAndUntouched(fx, 'Checkpoint line 2: hybrid signature verification failed');
});

test('a second genesis checkpoint (record_count 0) is refused whichever way it links to the first', { skip }, (t) => {
  // The (f) branch "a genesis checkpoint may only start the chain" cannot be reached: a genesis line must
  // carry the genesis previous hash (parser) while a second line must carry the first line's hash (link
  // check), and the link check runs first. So both ways of forging it end in an earlier refusal.
  const dir = tempDir(t, 'zn-ckref-gen-');
  const ledgerPath = path.join(dir, 'evidence.jsonl');
  fs.writeFileSync(ledgerPath, '');
  const keyDir = path.join(dir, 'keys');
  const sidecarPath = path.join(dir, ck.SIDECAR_NAME);
  const verifyLedgerFn = evidence.verifyEvidenceLedger;
  const kg = ck.keygen({ ledgerPath, keyDir, sidecarPath, verifyLedgerFn });
  assert.equal(kg.exitCode, 0, kg.error);
  const first = fs.readFileSync(sidecarPath, 'utf8').trim();
  assert.equal(JSON.parse(first).record_count, 0);
  const cases = [
    [forge(first, { prev_checkpoint_hash: JSON.parse(first).checkpoint_hash }), 'Checkpoint line 2: Invalid genesis checkpoint (record_count 0)'],
    [forge(first, { timestamp_utc: '2026-12-19T00:00:00Z' }), 'Checkpoint line 2: broken prev_checkpoint_hash chain'],
  ];
  for (const [second, expected] of cases) {
    fs.writeFileSync(sidecarPath, first + '\n' + second + '\n');
    const before = fs.readFileSync(sidecarPath);
    const v = ck.verifyCheckpoints({ ledgerPath, sidecarPath, keyDir, verifyLedgerFn });
    assert.equal(v.exitCode, 1);
    assert.equal(v.error, expected);
    assert.ok(fs.readFileSync(sidecarPath).equals(before));
  }
});

test('chain walk refuses a key that signs after its terminal handoff', { skip }, (t) => {
  // K1 hands off to K2 and the rotation stops there, so K1 may not sign again.
  const fx = chainFixture(t);
  const stop = ck.rotateKeys({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn, _stopAfterStep: 2 });
  assert.equal(stop.exitCode, 0, stop.error);
  const lines = fs.readFileSync(fx.sidecarPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  const handoff = JSON.parse(lines[2]);
  assert.equal(handoff.next_key_fingerprint, stop.pending_fingerprint);
  writeSidecar(fx, [...lines, forge(lines[2], { next_key_fingerprint: null, prev_checkpoint_hash: handoff.checkpoint_hash })]);
  assertRefusedAndUntouched(fx, `Checkpoint line 4: key ${fx.kg.key_fingerprint} signed after terminal handoff to ${stop.pending_fingerprint}`);
});

test('chain walk refuses a retired key that signs after a completed rotation', { skip }, (t) => {
  const fx = chainFixture(t);
  const k1 = fx.kg.key_fingerprint;
  const rot = ck.rotateKeys({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(rot.exitCode, 0, rot.error);
  const lines = fs.readFileSync(fx.sidecarPath, 'utf8').trim().split('\n');
  const last = JSON.parse(lines[lines.length - 1]);
  assert.equal(last.key_fingerprint, rot.key_fingerprint);
  assert.notEqual(rot.key_fingerprint, k1);
  writeSidecar(fx, [...lines, forge(lines[lines.length - 1], { key_fingerprint: k1, key_id: ck.keyIdFromFingerprint(k1), next_key_fingerprint: null, prev_checkpoint_hash: last.checkpoint_hash })]);
  assertRefusedAndUntouched(fx, `Checkpoint line ${lines.length + 1}: unchained or retired key switch to ${k1}`);
});

/* ---------------- Anchor ---------------- */

test('anchor file refusals: unknown key, bad signature, unparsable content', { skip }, (t) => {
  const fx = chainFixture(t);
  const anchorPath = path.join(fx.dir, 'anchor.jsonl');
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);

  const fp = sha256Hex('another fictitious key');
  fs.writeFileSync(anchorPath, forge(fx.lines[1], { key_fingerprint: fp, key_id: ck.keyIdFromFingerprint(fp) }) + '\n');
  let v = fx.verify({ anchor: anchorPath });
  assert.deepEqual([v.exitCode, v.error], [1, `Anchor file signed by unknown key ${fp}`]);

  fs.writeFileSync(anchorPath, forge(fx.lines[1], { timestamp_utc: '2026-12-19T00:00:00Z' }) + '\n');
  v = fx.verify({ anchor: anchorPath });
  assert.deepEqual([v.exitCode, v.error], [1, 'Anchor file signature verification failed']);

  fs.writeFileSync(anchorPath, 'this is not a checkpoint\n');
  v = fx.verify({ anchor: anchorPath });
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Invalid anchor file: Invalid checkpoint JSON: /);

  fs.writeFileSync(anchorPath, fx.lines[1].slice(0, 90) + '\n'); // a cut-off copy
  v = fx.verify({ anchor: anchorPath });
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Invalid anchor file: Invalid checkpoint JSON: /);

  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
});

test('anchor file that is a genuine checkpoint of another chain is refused as a mismatch', { skip }, (t) => {
  // Signed by the same (known) key but not part of this sidecar: the signature is valid, the chain is not.
  const fx = chainFixture(t);
  const other = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn, now: new Date('2026-12-19T08:00:00Z') });
  assert.equal(other.exitCode, 0, other.error);
  // Only the first two lines stay in the sidecar; the third is kept as the anchor.
  const all = fs.readFileSync(fx.sidecarPath, 'utf8').trim().split('\n');
  assert.equal(all.length, 3);
  const anchorPath = path.join(fx.dir, 'anchor.jsonl');
  fs.writeFileSync(anchorPath, all[2] + '\n');
  writeSidecar(fx, all.slice(0, 2));
  const v = fx.verify({ anchor: anchorPath });
  assert.equal(v.exitCode, 1);
  assert.equal(v.error, `Anchor mismatch: checkpoint ${JSON.parse(all[2]).checkpoint_hash}:5 not found in verified chain`);
});

test('inline anchor refusals: wrong hash, wrong count', { skip }, (t) => {
  const fx = chainFixture(t);
  const h = JSON.parse(fx.lines[1]).checkpoint_hash;
  let v = fx.verify({ anchor: `${HEX_A}:5` });
  assert.deepEqual([v.exitCode, v.error], [1, `Anchor mismatch: checkpoint ${HEX_A}:5 not found in verified chain`]);
  v = fx.verify({ anchor: `${h}:4` });
  assert.deepEqual([v.exitCode, v.error], [1, `Anchor mismatch: checkpoint ${h}:4 not found in verified chain`]);
  v = fx.verify({ anchor: `${h}:5` });
  assert.equal(v.exitCode, 0, v.error);
});

test('anchor spec refusals exit 2 before anything is read', (t) => {
  const dir = tempDir(t, 'zn-ckref-anc-');
  const ledgerPath = makeLedger(dir, 1);
  const call = (anchor) => ck.verifyCheckpoints({ ledgerPath, sidecarPath: path.join(dir, ck.SIDECAR_NAME), verifyLedgerFn: evidence.verifyEvidenceLedger, anchor });
  assert.deepEqual(call(''), { exitCode: 2, error: 'Empty --anchor value' });
  assert.deepEqual(call(`${HEX_A}:0`).exitCode, 2);
  assert.match(call(`${HEX_A}:0`).error, /^Invalid --anchor /);
  assert.match(call('9007199254740993').error, /^Invalid --anchor /);
  assert.deepEqual(call(`${HEX_A}:9007199254740993`), { exitCode: 2, error: 'Anchor record_count out of range' });
  assert.match(call(path.join(dir, 'missing.jsonl')).error, /must be a readable checkpoint file/);
  const asDir = call(dir);
  assert.equal(asDir.exitCode, 2);
  assert.equal(asDir.error, `Refused non-regular file: ${dir}`);
  const bad = ck.verifyCheckpoints({ ledgerPath, sidecarPath: path.join(dir, ck.SIDECAR_NAME), verifyLedgerFn: evidence.verifyEvidenceLedger, expectKey: 'XYZ' });
  assert.deepEqual(bad, { exitCode: 2, error: 'Invalid --expect-key: must be 64 lowercase hex characters.' });
  assert.equal(fs.existsSync(path.join(dir, ck.SIDECAR_NAME)), false);
});

test('anchor file that is a symlink is refused', { skip: process.platform === 'win32' ? 'symlinks need privileges on Windows' : false }, (t) => {
  const dir = tempDir(t, 'zn-ckref-sym-');
  const ledgerPath = makeLedger(dir, 1);
  const target = path.join(dir, 'real-anchor.jsonl');
  fs.writeFileSync(target, 'x\n');
  const link = path.join(dir, 'anchor-link.jsonl');
  fs.symlinkSync(target, link);
  const v = ck.verifyCheckpoints({ ledgerPath, sidecarPath: path.join(dir, ck.SIDECAR_NAME), verifyLedgerFn: evidence.verifyEvidenceLedger, anchor: link });
  assert.equal(v.exitCode, 2);
  assert.match(v.error, /^Refused symlink/);
});

test('unreadable anchor file is refused', { skip: skip || (process.platform === 'win32' ? 'POSIX modes only' : isRoot ? 'running as root: chmod 000 does not stop root' : false) }, (t) => {
  const fx = chainFixture(t);
  const anchorPath = path.join(fx.dir, 'anchor.jsonl');
  fs.writeFileSync(anchorPath, fx.lines[1] + '\n');
  fs.chmodSync(anchorPath, 0o000);
  t.after(() => { try { fs.chmodSync(anchorPath, 0o600); } catch (_) { /* gone */ } });
  const before = fs.readFileSync(fx.sidecarPath);
  const v = fx.verify({ anchor: anchorPath });
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Cannot read anchor file: EACCES/);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(before));
});

test('--expect-key that is not the signing key and does not chain to it is refused', { skip }, (t) => {
  const fx = chainFixture(t);
  const v = fx.verify({ expectKey: HEX_A });
  assert.equal(v.exitCode, 1);
  assert.equal(v.error, `Expected key ${HEX_A} does not match or chain to current signing key ${fx.kg.key_fingerprint}`);
  assert.equal(fx.verify({ expectKey: fx.kg.key_fingerprint }).exitCode, 0);
});

/* ---------------- Pack signature verification ---------------- */

function packFixture(t, { chainRecords = 2 } = {}) {
  const dir = tempDir(t, 'zn-ckref-pack-');
  const keyDir = path.join(dir, 'keys');
  const kp = ck.generateHybridKeyPair(backend);
  fs.mkdirSync(keyDir, { mode: 0o700 });
  ck.securePrivateKeyDir(keyDir);
  for (const [name, content] of [
    [ck.KEY_FILES.edPriv, kp.edPrivPem], [ck.KEY_FILES.edPub, kp.edPubPem],
    [ck.KEY_FILES.mldsaPriv, kp.mldsaPrivPem], [ck.KEY_FILES.mldsaPub, kp.mldsaPubPem],
  ]) fs.writeFileSync(path.join(keyDir, name), content, { mode: 0o600 });
  const packDir = path.join(dir, 'pack');
  fs.mkdirSync(packDir);
  const manifest = JSON.stringify({ files: [], version: 1 }) + '\n';
  fs.writeFileSync(path.join(packDir, 'manifest.json'), manifest);
  const args = { packDir, manifestSha256: sha256Hex(manifest), chainRecords, chainTipRecordHash: sha256Hex('fictitious chain tip'), keyDir };
  return { dir, keyDir, kp, packDir, args, sigPath: path.join(packDir, ck.PACK_SIG_NAME), manifest };
}

function signPack(fx) {
  const s = ck.signEvidencePack({ outDir: fx.packDir, manifestSha256: fx.args.manifestSha256, chainRecords: fx.args.chainRecords, chainTipRecordHash: fx.args.chainTipRecordHash, keyDir: fx.keyDir });
  assert.equal(s.signed, true, s.note);
}

test('pack verification refuses a chain_records or chain tip that differs from chain.json', { skip }, (t) => {
  const fx = packFixture(t);
  signPack(fx);
  const before = fs.readFileSync(fx.sigPath);
  let v = ck.verifyEvidencePackSignature({ ...fx.args, chainRecords: 3 });
  assert.deepEqual([v.exitCode, v.present, v.error], [1, true, 'checkpoint.sig.json chain_records does not match chain.json']);
  v = ck.verifyEvidencePackSignature({ ...fx.args, chainTipRecordHash: HEX_A });
  assert.deepEqual([v.exitCode, v.present, v.error], [1, true, 'checkpoint.sig.json chain_tip_record_hash does not match chain.json']);
  v = ck.verifyEvidencePackSignature({ ...fx.args, chainRecords: 0, chainTipRecordHash: null });
  assert.deepEqual([v.exitCode, v.error], [1, 'checkpoint.sig.json chain_records does not match chain.json']);
  assert.ok(fs.readFileSync(fx.sigPath).equals(before));
});

test('pack verification refuses a signer that is not the expected key, and never reports it trusted', { skip }, (t) => {
  const fx = packFixture(t);
  signPack(fx);
  const v = ck.verifyEvidencePackSignature({ ...fx.args, expectKey: HEX_A });
  assert.equal(v.exitCode, 1);
  assert.equal(v.error, `Pack signer ${fx.kp.key_fingerprint} does not match --expect-key ${HEX_A}`);
  assert.equal(v.trusted, undefined);
  assert.deepEqual(ck.verifyEvidencePackSignature({ ...fx.args, expectKey: 'nope' }), { exitCode: 2, error: 'Invalid --expect-key: must be 64 lowercase hex characters.' });
  assert.deepEqual(ck.verifyEvidencePackSignature({ ...fx.args, keyDir: path.join(fx.dir, 'missing') }), { exitCode: 2, error: `--key-dir does not exist: ${path.join(fx.dir, 'missing')}` });
});

test('pack verification refuses a missing signature when one is required, a truncated one and a non-canonical one', { skip }, (t) => {
  const fx = packFixture(t);
  const req = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.deepEqual(req, { exitCode: 1, present: false, error: 'Pack is unsigned (checkpoint.sig.json is missing) and a trusted signature was required.' });
  assert.equal(ck.verifyEvidencePackSignature({ ...fx.args, expectKey: HEX_A }).exitCode, 1);

  signPack(fx);
  const good = fs.readFileSync(fx.sigPath, 'utf8');
  fs.writeFileSync(fx.sigPath, good.slice(0, Math.floor(good.length / 2)));
  let v = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Invalid checkpoint\.sig\.json: /);

  fs.writeFileSync(fx.sigPath, good.replace('"kind":', '"kind": '));
  v = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.deepEqual([v.exitCode, v.error], [1, 'checkpoint.sig.json is not byte-for-byte canonical JSON']);

  fs.writeFileSync(fx.sigPath, '');
  v = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Invalid checkpoint\.sig\.json: /);
});

test('unreadable pack signature file is refused', { skip: skip || (process.platform === 'win32' ? 'POSIX modes only' : isRoot ? 'running as root: chmod 000 does not stop root' : false) }, (t) => {
  const fx = packFixture(t);
  signPack(fx);
  fs.chmodSync(fx.sigPath, 0o000);
  t.after(() => { try { fs.chmodSync(fx.sigPath, 0o600); } catch (_) { /* gone */ } });
  const v = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.equal(v.exitCode, 1);
  assert.equal(v.present, true);
  assert.match(v.error, /^EACCES/);
});

test('pack verification refuses a trusted key folder that other users can write to', { skip: skip || (process.platform === 'win32' ? 'POSIX modes only' : false) }, (t) => {
  const fx = packFixture(t);
  signPack(fx);
  fs.chmodSync(fx.keyDir, 0o770);
  const v = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.equal(v.exitCode, 1);
  assert.equal(v.present, true);
  assert.match(v.error, /^Refused key folder .*other users can write to it \(mode 770\)/);
  assert.equal(v.trusted, undefined);
});

test('pack verification of a pack with no chain records refuses a signature that claims a chain tip', { skip }, (t) => {
  const fx = packFixture(t, { chainRecords: 0 });
  const s = ck.signEvidencePack({ outDir: fx.packDir, manifestSha256: fx.args.manifestSha256, chainRecords: 0, chainTipRecordHash: fx.args.chainTipRecordHash, keyDir: fx.keyDir });
  assert.equal(s.signed, true, s.note);
  assert.equal(JSON.parse(fs.readFileSync(fx.sigPath, 'utf8')).chain_tip_record_hash, null);
  assert.equal(ck.verifyEvidencePackSignature({ ...fx.args, chainTipRecordHash: null, requireSignature: true }).exitCode, 0);
  const v = ck.verifyEvidencePackSignature({ ...fx.args, chainRecords: 1, requireSignature: true });
  assert.deepEqual([v.exitCode, v.error], [1, 'checkpoint.sig.json chain_records does not match chain.json']);
});

test('pack signing leaves the pack unsigned when the key folder has no keys, and verification says so', { skip }, (t) => {
  const fx = packFixture(t);
  const emptyKeys = path.join(fx.dir, 'no-keys');
  fs.mkdirSync(emptyKeys, { mode: 0o700 });
  const s = ck.signEvidencePack({ outDir: fx.packDir, manifestSha256: fx.args.manifestSha256, chainRecords: 2, chainTipRecordHash: fx.args.chainTipRecordHash, keyDir: emptyKeys });
  assert.equal(s.signed, false);
  assert.match(s.note, /^Pack is unsigned \(no active checkpoint keys/);
  assert.equal(fs.existsSync(fx.sigPath), false);
});

/* ---------------- Truncated files ---------------- */

test('a checkpoint line cut off before its newline is refused as a truncated tail; one cut off before the end is invalid JSON', { skip }, (t) => {
  const fx = chainFixture(t);
  // Cut off with no newline: truncated tail, the recovery text names the file.
  writeSidecar(fx, null, fx.lines[0] + '\n' + fx.lines[1].slice(0, 100));
  let before = fs.readFileSync(fx.sidecarPath);
  let v = fx.verify();
  assert.equal(v.exitCode, 1);
  assert.equal(v.truncated_tail, true);
  assert.match(v.error, /ends with an incomplete line/);
  let c = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(c.exitCode, 1);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(before));

  // Cut off but newline-terminated (the newline came from a later append): the line is not JSON.
  writeSidecar(fx, null, fx.lines[0] + '\n' + fx.lines[1].slice(0, 100) + '\n');
  before = fs.readFileSync(fx.sidecarPath);
  v = fx.verify();
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Checkpoint line 2: Invalid checkpoint JSON: /);
  c = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(c.exitCode, 1);
  assert.match(c.error, /^Cannot checkpoint: existing checkpoints failed verification \(Checkpoint line 2: Invalid checkpoint JSON/);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(before));

  // An empty line in the middle is refused the same way.
  writeSidecar(fx, [fx.lines[0], '', fx.lines[1]]);
  v = fx.verify();
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Checkpoint line 2: Invalid checkpoint JSON: /);
});

/* ---------------- Disk full, wrong owner, clock, concurrent writers ---------------- */

// Makes a write of data that contains `marker` fail with ENOSPC, as a full disk would. Other writes
// (lock files, the ledger) go through untouched.
function failWritesContaining(t, marker) {
  const orig = fs.writeSync;
  const hits = [];
  t.mock.method(fs, 'writeSync', (fd, buf, ...rest) => {
    const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
    if (text.includes(marker)) {
      hits.push(fd);
      const err = new Error('ENOSPC: no space left on device, write');
      err.code = 'ENOSPC';
      err.errno = -28;
      err.syscall = 'write';
      throw err;
    }
    return orig(fd, buf, ...rest);
  });
  return hits;
}

test('a disk-full error while appending a checkpoint is reported and the sidecar is unchanged', { skip }, (t) => {
  const fx = chainFixture(t);
  addRecords(fx.ledgerPath, 1, 'fresh');
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);
  const hits = failWritesContaining(t, '"kind":"ledger-checkpoint"');
  const r = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(hits.length, 1);
  assert.equal(r.exitCode, 1);
  assert.equal(r.code, 'ENOSPC');
  assert.match(r.error, /^ENOSPC/);
  assert.equal(r.checkpoint, undefined);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
  assert.equal(fs.existsSync(fx.sidecarPath + '.lock'), false, 'the lock is released after the failure');
  t.mock.restoreAll();
  // After the disk has room again the same call succeeds and signs the new record.
  const ok = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(ok.exitCode, 0, ok.error);
  assert.equal(ok.checkpoint.record_count, 6);
});

test('a disk-full error during automatic checkpointing signs nothing, keeps the ledger writable and warns once', { skip }, (t) => {
  const fx = chainFixture(t);
  addRecords(fx.ledgerPath, 1, 'fresh');
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);
  failWritesContaining(t, '"kind":"ledger-checkpoint"');
  const warnings = [];
  t.mock.method(process.stderr, 'write', (s) => { warnings.push(String(s)); return true; });
  ck._resetAutoBackoff();
  const args = { ledgerPath: fx.ledgerPath, verifyLedgerFn: fx.verifyLedgerFn, intervalRecords: 1, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath };
  assert.equal(ck.maybeAutoCheckpoint(args), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /automatic evidence checkpoint skipped \(ENOSPC/);
  // A second try inside the back-off window does not sign and does not warn again.
  assert.equal(ck.maybeAutoCheckpoint(args), null);
  assert.equal(warnings.length, 1);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
  ck._resetAutoBackoff();
});

test('a disk-full error while writing the pack signature is reported as an unsigned pack', { skip }, (t) => {
  const fx = packFixture(t);
  failWritesContaining(t, '"kind":"evidence-pack-checkpoint"');
  const s = ck.signEvidencePack({ outDir: fx.packDir, manifestSha256: fx.args.manifestSha256, chainRecords: 2, chainTipRecordHash: fx.args.chainTipRecordHash, keyDir: fx.keyDir });
  assert.equal(s.signed, false);
  assert.match(s.note, /^Pack is unsigned \(signing failed: ENOSPC/);
  t.mock.restoreAll();
  // Whatever was left behind must be refused, never accepted as a signature.
  const v = ck.verifyEvidencePackSignature({ ...fx.args, requireSignature: true });
  assert.equal(v.exitCode, 1);
});

test('a failed pack signature write leaves no signature file behind', { skip, todo: 'signEvidencePack leaves an empty checkpoint.sig.json after a failed write, which blocks signing the pack again' }, (t) => {
  const fx = packFixture(t);
  failWritesContaining(t, '"kind":"evidence-pack-checkpoint"');
  const s = ck.signEvidencePack({ outDir: fx.packDir, manifestSha256: fx.args.manifestSha256, chainRecords: 2, chainTipRecordHash: fx.args.chainTipRecordHash, keyDir: fx.keyDir });
  assert.equal(s.signed, false);
  assert.equal(fs.existsSync(fx.sigPath), false);
  t.mock.restoreAll();
  signPack(fx); // a retry on the same folder works once there is room again
});

test('a key folder owned by another account is refused for signing and for verifying', { skip: skip || (process.platform === 'win32' || typeof process.getuid !== 'function' ? 'POSIX owners only' : false) }, (t) => {
  const fx = chainFixture(t);
  addRecords(fx.ledgerPath, 1, 'fresh');
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);
  // Same files, but the process now reports a different account, so every file looks owned by someone else.
  t.mock.method(process, 'getuid', () => 424242);
  t.mock.method(process, 'geteuid', () => 424242);
  const c = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(c.exitCode, 1);
  assert.match(c.error, /^Cannot checkpoint: existing checkpoints failed verification \(Refused key folder .* it belongs to another user/);
  assert.equal(c.checkpoint, undefined);
  const v = fx.verify();
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Refused key folder .* it belongs to another user/);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
});

test('a key folder that other users can write to is refused', { skip: skip || (process.platform === 'win32' ? 'POSIX modes only' : false) }, (t) => {
  const fx = chainFixture(t);
  fs.chmodSync(fx.keyDir, 0o770);
  const v = fx.verify();
  assert.equal(v.exitCode, 1);
  assert.match(v.error, /^Refused key folder .*other users can write to it \(mode 770\)/);
  const c = ck.createCheckpoint({ ledgerPath: fx.ledgerPath, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath, verifyLedgerFn: fx.verifyLedgerFn });
  assert.equal(c.exitCode, 1);
});

test('a clock that went backwards does not make an automatic checkpoint due', { skip }, (t) => {
  const fx = chainFixture(t);
  addRecords(fx.ledgerPath, 1, 'fresh');
  const last = JSON.parse(fx.lines[1]);
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);
  ck._resetAutoBackoff();
  const res = ck.maybeAutoCheckpoint({
    ledgerPath: fx.ledgerPath,
    verifyLedgerFn: fx.verifyLedgerFn,
    intervalRecords: 100,
    intervalSeconds: 60,
    nowMs: Date.parse(last.timestamp_utc) - 24 * 3600 * 1000, // a day before the last checkpoint
    keyDir: fx.keyDir,
    sidecarPath: fx.sidecarPath,
  });
  assert.equal(res, null);
  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
  // The same state with the clock moved forward past the interval does sign.
  const later = ck.maybeAutoCheckpoint({
    ledgerPath: fx.ledgerPath,
    verifyLedgerFn: fx.verifyLedgerFn,
    intervalRecords: 100,
    intervalSeconds: 60,
    nowMs: Date.parse(last.timestamp_utc) + 3600 * 1000,
    keyDir: fx.keyDir,
    sidecarPath: fx.sidecarPath,
  });
  assert.ok(later && later.record_count === 6);
  ck._resetAutoBackoff();
});

test('a checkpoint lock held by another writer is not waited for by automatic checkpointing, and manual use gets a clear error', { skip }, (t) => {
  const fx = chainFixture(t);
  addRecords(fx.ledgerPath, 1, 'fresh');
  const lock = evidence._lock;
  const lockPath = fx.sidecarPath + '.lock';
  const token = lock.acquireLock(lockPath, 0, 15000);
  t.after(() => { try { lock.releaseLock(lockPath, token); } catch (_) { /* already released */ } });
  const sidecarBefore = fs.readFileSync(fx.sidecarPath);

  const warnings = [];
  t.mock.method(process.stderr, 'write', (s) => { warnings.push(String(s)); return true; });
  ck._resetAutoBackoff();
  const started = Date.now();
  const res = ck.maybeAutoCheckpoint({ ledgerPath: fx.ledgerPath, verifyLedgerFn: fx.verifyLedgerFn, intervalRecords: 1, keyDir: fx.keyDir, sidecarPath: fx.sidecarPath });
  assert.equal(res, null);
  assert.ok(Date.now() - started < 2000, 'it did not wait for the lock');
  assert.deepEqual(warnings, []);

  assert.throws(() => ck._withSidecarLock(fx.sidecarPath, () => 'ran', { waitMs: 0 }), new Error(`Could not acquire checkpoint lock: ${lockPath}`));
  assert.equal(ck._withSidecarLock(fx.sidecarPath, () => 'ran', { waitMs: 0, onBusy: () => 'busy' }), 'busy');

  assert.ok(fs.readFileSync(fx.sidecarPath).equals(sidecarBefore));
  lock.releaseLock(lockPath, token);
  ck._resetAutoBackoff();
});
