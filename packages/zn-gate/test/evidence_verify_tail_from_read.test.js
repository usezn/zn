'use strict';

// verify decides whether the last line is a cut-off write from the bytes it has already read
// (do they end with a newline?), never from a second look at the file. A malformed line that
// ends with a newline is still damage; only an unterminated last line is an incomplete tail.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { logEvidence, verifyEvidenceLedger } = require('../lib/evidence');

function tmpFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-tail-read-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'evidence.jsonl');
}

function seed(file, n) {
  for (let i = 0; i < n; i++) {
    assert.ok(logEvidence({ payload: `example-${i}`, tool_name: 'bash' }, file, { noStats: true }));
  }
}

test('bytes that end in the middle of a record are an incomplete tail', (t) => {
  const file = tmpFile(t);
  seed(file, 3);
  const data = fs.readFileSync(file);
  fs.writeFileSync(file, data.subarray(0, data.length - 30));
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, false);
  assert.equal(v.truncated_tail, true, v.error);
  assert.equal(v.verified, 2);
  assert.equal(v.broken_index, 2);
});

test('a garbage line that ends with a newline is malformed, not an incomplete tail', (t) => {
  const file = tmpFile(t);
  seed(file, 2);
  fs.appendFileSync(file, '{"id":"ev_not json at all\n');
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, false);
  assert.equal(v.truncated_tail, undefined);
  assert.equal(v.broken_index, 2);
  assert.match(v.error, /^Malformed JSON at line 3/);
});

test('an empty file verifies with no records', (t) => {
  const file = tmpFile(t);
  fs.writeFileSync(file, '');
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.equal(v.total, 0);
  assert.equal(v.truncated_tail, undefined);
});

test('a log that ends with exactly one newline verifies', (t) => {
  const file = tmpFile(t);
  seed(file, 3);
  const data = fs.readFileSync(file);
  assert.equal(data[data.length - 1], 0x0a);
  assert.notEqual(data[data.length - 2], 0x0a);
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.equal(v.total, 3);
});

test('verify opens the log once and does not look at it again for the tail', (t) => {
  const file = tmpFile(t);
  seed(file, 2);
  const data = fs.readFileSync(file);
  fs.writeFileSync(file, data.subarray(0, data.length - 30));
  const orig = fs.openSync;
  let opens = 0;
  fs.openSync = function (p, ...rest) {
    if (p === file) opens++;
    return orig.call(this, p, ...rest);
  };
  let v;
  try { v = verifyEvidenceLedger(file); } finally { fs.openSync = orig; }
  assert.equal(v.truncated_tail, true, v.error);
  assert.equal(opens, 1);
});
