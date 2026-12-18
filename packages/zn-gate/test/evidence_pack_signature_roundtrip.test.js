'use strict';
/* Round trip for evidence pack signing: a fresh hybrid key pair signs a small pack, the signature
   verifies, and changing one byte of the pack makes verification fail. Skipped when ML-DSA-65 is
   not available (neither in node:crypto nor through a trusted openssl binary). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { tempDir } = require('./helpers/tmp');
const ck = require('../lib/evidence_checkpoints');

const backend = ck.probeBackend({ allowSubprocess: true });
const skip = backend.available ? false : 'ML-DSA-65 backend unavailable';

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Writes a fresh key pair into keyDir with the same layout and access as "zn-gate evidence keygen".
function writeKeyPair(keyDir) {
  const kp = ck.generateHybridKeyPair(backend);
  fs.mkdirSync(keyDir, { mode: 0o700 });
  ck.securePrivateKeyDir(keyDir);
  const files = [
    [ck.KEY_FILES.edPriv, kp.edPrivPem],
    [ck.KEY_FILES.edPub, kp.edPubPem],
    [ck.KEY_FILES.mldsaPriv, kp.mldsaPrivPem],
    [ck.KEY_FILES.mldsaPub, kp.mldsaPubPem],
  ];
  for (const [name, content] of files) {
    fs.writeFileSync(path.join(keyDir, name), content, { mode: 0o600 });
  }
  return kp;
}

function makePack(dir) {
  const packDir = path.join(dir, 'pack');
  fs.mkdirSync(packDir);
  const manifest = JSON.stringify({ files: [{ name: 'evidence.jsonl', sha256: sha256Hex('example') }], version: 1 }) + '\n';
  fs.writeFileSync(path.join(packDir, 'manifest.json'), manifest);
  return { packDir, manifestPath: path.join(packDir, 'manifest.json') };
}

test('generateHybridKeyPair and signHybrid: a signature verifies, and fails after one byte changes', { skip }, (t) => {
  const dir = tempDir(t, 'zn-pack-sig-');
  const keyDir = path.join(dir, 'keys');
  const kp = writeKeyPair(keyDir);
  assert.match(kp.key_fingerprint, /^[0-9a-f]{64}$/);

  const message = Buffer.from('small example pack\n');
  const sigs = ck.signHybrid(
    message,
    path.join(keyDir, ck.KEY_FILES.edPriv),
    path.join(keyDir, ck.KEY_FILES.mldsaPriv),
    backend,
  );
  const edSig = Buffer.from(sigs.ed25519, 'base64');
  const mlSig = Buffer.from(sigs.ml_dsa_65, 'base64');
  assert.equal(ck.verifyHybrid(message, kp.edPubPem, kp.mldsaPubPem, edSig, mlSig, backend), true);

  const changed = Buffer.from(message);
  changed[0] ^= 0x01;
  assert.equal(ck.verifyHybrid(changed, kp.edPubPem, kp.mldsaPubPem, edSig, mlSig, backend), false);
});

test('signEvidencePack and verifyEvidencePackSignature: a signed pack verifies, and fails after one byte of it changes', { skip }, (t) => {
  const dir = tempDir(t, 'zn-pack-sig-');
  const keyDir = path.join(dir, 'keys');
  const kp = writeKeyPair(keyDir);
  const { packDir, manifestPath } = makePack(dir);
  const chainRecords = 2;
  const chainTipRecordHash = sha256Hex('example chain tip');

  const signed = ck.signEvidencePack({
    outDir: packDir,
    manifestSha256: sha256Hex(fs.readFileSync(manifestPath)),
    chainRecords,
    chainTipRecordHash,
    keyDir,
  });
  assert.equal(signed.signed, true, signed.note);
  assert.equal(signed.key_fingerprint, kp.key_fingerprint);
  assert.ok(fs.existsSync(path.join(packDir, ck.PACK_SIG_NAME)));

  const verifyArgs = () => ({
    packDir,
    manifestSha256: sha256Hex(fs.readFileSync(manifestPath)),
    chainRecords,
    chainTipRecordHash,
    keyDir,
    requireSignature: true,
  });

  const ok = ck.verifyEvidencePackSignature(verifyArgs());
  assert.equal(ok.exitCode, 0, ok.error);
  assert.equal(ok.present, true);
  assert.equal(ok.trusted, true);
  assert.equal(ok.key_fingerprint, kp.key_fingerprint);

  // Change one byte of the Ed25519 signature in the signature file: the hybrid check fails.
  const sigPath = path.join(packDir, ck.PACK_SIG_NAME);
  const original = fs.readFileSync(sigPath, 'utf8');
  const record = JSON.parse(original);
  const edSig = Buffer.from(record.signatures.ed25519, 'base64');
  edSig[0] ^= 0x01;
  record.signatures.ed25519 = edSig.toString('base64');
  fs.writeFileSync(sigPath, ck.canonicalJson(record) + '\n');
  const badSig = ck.verifyEvidencePackSignature(verifyArgs());
  assert.equal(badSig.exitCode, 1);
  assert.match(badSig.error, /hybrid signature verification failed/);
  fs.writeFileSync(sigPath, original);
  assert.equal(ck.verifyEvidencePackSignature(verifyArgs()).exitCode, 0);

  // Change one byte of the signed manifest: its hash no longer matches the signature file.
  const bytes = fs.readFileSync(manifestPath);
  bytes[0] ^= 0x01;
  fs.writeFileSync(manifestPath, bytes);
  const bad = ck.verifyEvidencePackSignature(verifyArgs());
  assert.equal(bad.exitCode, 1);
  assert.match(bad.error, /manifest_sha256 does not match/);
});
