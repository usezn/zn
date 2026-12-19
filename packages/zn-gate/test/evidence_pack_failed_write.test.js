'use strict';
/* A failed write of a pack file must not leave a partial file behind (a partial manifest.json would pass for a
   finished pack), and a file that already exists must never be removed. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { tempDir } = require('./helpers/tmp');
const { writeEvidencePack } = require('../lib/evidence');

function failingWrite(match) {
  const realWrite = fs.writeSync;
  fs.writeSync = function (fd, buf, ...rest) {
    if (Buffer.isBuffer(buf) && match(buf)) {
      const err = new Error('no space left on device');
      err.code = 'ENOSPC';
      throw err;
    }
    return realWrite.call(fs, fd, buf, ...rest);
  };
  return () => { fs.writeSync = realWrite; };
}

test('a failed manifest write leaves no manifest.json and a retry into a fresh folder works', (t) => {
  const dir = tempDir(t, 'zn-pack-fail-');
  const log = path.join(dir, 'evidence.jsonl');
  fs.writeFileSync(log, '');
  const out = path.join(dir, 'pack');
  const restore = failingWrite((b) => b.toString('utf8').includes('"pack_time_utc"'));
  try {
    assert.throws(() => writeEvidencePack(out, { generator: 'test' }, log), /no space left/);
  } finally {
    restore();
  }
  assert.equal(fs.existsSync(path.join(out, 'manifest.json')), false);
  assert.equal(fs.existsSync(path.join(out, 'README.txt')), true);

  const out2 = path.join(dir, 'pack2');
  const res = writeEvidencePack(out2, { generator: 'test' }, log);
  assert.equal(res.valid, true);
  assert.ok(fs.statSync(path.join(out2, 'manifest.json')).size > 0);
});

test('a pack file that already exists is refused and left untouched', (t) => {
  const dir = tempDir(t, 'zn-pack-exists-');
  const { writeFileExclusive } = require('../lib/evidence_checkpoints');
  const f = path.join(dir, 'summary.json');
  fs.writeFileSync(f, 'earlier\n');
  assert.throws(() => writeFileExclusive(f, Buffer.from('new'), 0o600), /EEXIST/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'earlier\n');
});
