'use strict';

// Small helpers of lib/evidence_checkpoints.js: the UTC timestamp format, the canonical PEM encoding and the default
// key folder and checkpoint sidecar paths. The Python package (zn_gate.evidence_checkpoints) gives the same values.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

const ck = require('../lib/evidence_checkpoints');
const stats = require('../lib/stats');
const { tempDir } = require('./helpers/tmp');

test('formatUtcTimestamp drops milliseconds and keeps the Z suffix', () => {
  assert.equal(ck.formatUtcTimestamp(new Date(0)), '1970-01-01T00:00:00Z');
  assert.equal(ck.formatUtcTimestamp(new Date(Date.UTC(2024, 1, 29, 23, 59, 59, 999))), '2024-02-29T23:59:59Z');
  assert.equal(ck.isValidUtcTimestamp(ck.formatUtcTimestamp(new Date(0))), true);
  assert.equal(ck.isValidUtcTimestamp('2024-02-29T23:59:59Z'), true);
  assert.match(ck.formatUtcTimestamp(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test('encodeCanonicalPem writes BEGIN and END lines and a body wrapped at 64 columns', () => {
  const der = Buffer.alloc(100, 0xab); // 100 bytes -> 136 base64 characters -> lines of 64, 64 and 8
  const pem = ck.encodeCanonicalPem('PUBLIC KEY', der);
  assert.ok(pem.endsWith('\n'));
  const lines = pem.slice(0, -1).split('\n');
  assert.equal(lines[0], '-----BEGIN PUBLIC KEY-----');
  assert.equal(lines[lines.length - 1], '-----END PUBLIC KEY-----');
  const body = lines.slice(1, -1);
  assert.deepEqual(body.map((l) => l.length), [64, 64, 8]);
  assert.equal(body.join(''), der.toString('base64'));
  assert.deepEqual(ck.decodeCanonicalPem(pem, 'PUBLIC KEY', 100), der);
});

test('encodeCanonicalPem keeps a body of exactly 64 characters on one line', () => {
  const der = Buffer.alloc(48, 1); // 48 bytes -> 64 base64 characters
  const pem = ck.encodeCanonicalPem('PUBLIC KEY', der);
  assert.equal(pem, `-----BEGIN PUBLIC KEY-----\n${der.toString('base64')}\n-----END PUBLIC KEY-----\n`);
});

test('default key folder and sidecar path are absolute and end with the expected names', (t) => {
  const home = tempDir(t, 'zn-ck-home-');
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ZN_HOME: process.env.ZN_HOME };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.ZN_HOME;
  assert.equal(os.homedir(), home);

  const znDir = stats.znHome();
  assert.equal(znDir, path.join(home, '.zn'));

  const keyDir = ck.defaultKeyDir(znDir);
  assert.ok(path.isAbsolute(keyDir));
  assert.equal(keyDir, path.join(home, '.zn', 'keys'));
  assert.equal(path.basename(keyDir), 'keys');

  const ledger = path.join(znDir, 'evidence.jsonl');
  const sidecar = ck.defaultSidecarPath(ledger);
  assert.ok(path.isAbsolute(sidecar));
  assert.equal(ck.SIDECAR_NAME, 'evidence.checkpoints.jsonl');
  assert.equal(sidecar, path.join(home, '.zn', 'evidence.checkpoints.jsonl'));
  assert.equal(path.dirname(sidecar), path.dirname(ledger));
});
