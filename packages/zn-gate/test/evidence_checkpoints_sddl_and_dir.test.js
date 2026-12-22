'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { tempDir } = require('./helpers/tmp');
const ck = require('../lib/evidence_checkpoints');

test('parseSddlDacl reads two ACEs with their trustee and rights', () => {
  const sddl = 'O:S-1-5-21-1-2-3-1001G:SYD:P(A;OICI;FA;;;SY)(A;;FR;;;S-1-5-21-1-2-3-1001)';
  const aces = ck.parseSddlDacl(sddl);
  assert.equal(aces.length, 2);

  assert.equal(aces[0].type, 'A');
  assert.equal(aces[0].flags, 'OICI');
  assert.equal(aces[0].inheritOnly, false);
  assert.equal(aces[0].sid, 'S-1-5-18'); // SY alias resolved to SYSTEM
  assert.equal(aces[0].rights, 0x1f01ff); // FA

  assert.equal(aces[1].type, 'A');
  assert.equal(aces[1].flags, '');
  assert.equal(aces[1].inheritOnly, false);
  assert.equal(aces[1].sid, 'S-1-5-21-1-2-3-1001');
  assert.equal(aces[1].rights, 0x120089); // FR
});

test('parseSddlDacl returns an empty list for a DACL with no entries', () => {
  assert.deepEqual(ck.parseSddlDacl('D:'), []);
  assert.deepEqual(ck.parseSddlDacl('O:BAD:P'), []);
});

test('securePrivateKeyDir accepts an owner-only directory and keeps mode 0o700', { skip: process.platform === 'win32' && 'checks POSIX mode 0700 on the key folder; Windows uses ACLs (SDDL tests cover it)' }, (t) => {
  const dir = path.join(tempDir(t, 'zn-keydir-'), 'keys');
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  assert.doesNotThrow(() => ck.securePrivateKeyDir(dir));
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('securePrivateKeyDir refuses a directory other users can read', { skip: process.platform === 'win32' && 'checks POSIX mode bits on the key folder; Windows uses ACLs' }, (t) => {
  const dir = path.join(tempDir(t, 'zn-keydir-'), 'keys');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o755);
  assert.throws(() => ck.securePrivateKeyDir(dir), /overly permissive mode 755/);
});

test('sidecarTruncatedRecoveryProcedure names the sidecar file and the key directory', () => {
  const sidecar = path.join('example', 'evidence', 'checkpoints.jsonl');
  const keyDir = path.join('example', 'keys');
  const text = ck.sidecarTruncatedRecoveryProcedure(sidecar, keyDir);
  assert.equal(typeof text, 'string');
  assert.ok(text.length > 0);
  assert.ok(text.includes(sidecar));
  assert.ok(text.includes(keyDir));
  assert.match(text, /Recovery procedure/);
});
