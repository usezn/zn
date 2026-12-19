'use strict';
/* A failed write of the pack signature must not leave a file behind, and a file that already exists
   must never be removed. Skipped when ML-DSA-65 is not available. */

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

function setup(t) {
  const dir = tempDir(t, 'zn-pack-sig-fail-');
  const keyDir = path.join(dir, 'keys');
  const kp = ck.generateHybridKeyPair(backend);
  fs.mkdirSync(keyDir, { mode: 0o700 });
  ck.securePrivateKeyDir(keyDir);
  const files = [
    [ck.KEY_FILES.edPriv, kp.edPrivPem],
    [ck.KEY_FILES.edPub, kp.edPubPem],
    [ck.KEY_FILES.mldsaPriv, kp.mldsaPrivPem],
    [ck.KEY_FILES.mldsaPub, kp.mldsaPubPem],
  ];
  for (const [name, content] of files) fs.writeFileSync(path.join(keyDir, name), content, { mode: 0o600 });
  const packDir = path.join(dir, 'pack');
  fs.mkdirSync(packDir);
  const manifest = JSON.stringify({ files: [{ name: 'evidence.jsonl', sha256: sha256Hex('example') }], version: 1 }) + '\n';
  fs.writeFileSync(path.join(packDir, 'manifest.json'), manifest);
  const args = {
    outDir: packDir,
    manifestSha256: sha256Hex(manifest),
    chainRecords: 2,
    chainTipRecordHash: sha256Hex('example chain tip'),
    keyDir,
  };
  return { packDir, args, sigPath: path.join(packDir, ck.PACK_SIG_NAME) };
}

test('a failed signature write leaves no file and a retry signs the pack', { skip }, (t) => {
  const { args, sigPath } = setup(t);
  const realWrite = fs.writeSync;
  fs.writeSync = function (fd, buf, ...rest) {
    if (Buffer.isBuffer(buf) && buf.toString('utf8').includes('"signatures"')) {
      const err = new Error('no space left on device');
      err.code = 'ENOSPC';
      throw err;
    }
    return realWrite.call(fs, fd, buf, ...rest);
  };
  let failed;
  try {
    failed = ck.signEvidencePack(args);
  } finally {
    fs.writeSync = realWrite;
  }
  assert.equal(failed.signed, false);
  assert.match(failed.note, /no space left/);
  assert.equal(fs.existsSync(sigPath), false);

  const retry = ck.signEvidencePack(args);
  assert.equal(retry.signed, true, retry.note);
  assert.ok(fs.statSync(sigPath).size > 0);
});

test('a signature file that already exists is refused and left untouched', { skip }, (t) => {
  const { args, sigPath } = setup(t);
  fs.writeFileSync(sigPath, 'earlier content\n');
  const res = ck.signEvidencePack(args);
  assert.equal(res.signed, false);
  assert.equal(fs.readFileSync(sigPath, 'utf8'), 'earlier content\n');
});
