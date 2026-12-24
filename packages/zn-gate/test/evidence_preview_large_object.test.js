'use strict';
// The preview of a large object payload is built from the start of its serialisation only: the work (values
// visited, text handed to the redaction engine) does not grow with the size of the payload, and the preview is
// still redacted. The hash still covers the whole payload.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rules = require('../lib/rules');
const evidence = require('../lib/evidence');

// Fake key, built in pieces.
const KEY = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';

function withSpy(fn) {
  const real = rules.redactSecrets;
  const seen = { calls: 0, chars: 0 };
  rules.redactSecrets = (t, ...rest) => { seen.calls += 1; seen.chars += String(t).length; return real(t, ...rest); };
  try { return fn(seen); } finally { rules.redactSecrets = real; }
}

function write(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-large-'));
  try {
    return evidence.logEvidence({ agent: 'test', payload, verdict: 'block' }, path.join(dir, 'evidence.jsonl'), { noStats: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a 10 MB array of objects: preview redacted, only the start of it is walked', () => {
  const items = [{ note: 'token ' + KEY, n: 0 }];
  for (let i = 1; i < 100000; i++) items.push({ note: 'x'.repeat(80), n: i, nested: { a: ['y'.repeat(20)] } });
  const text = JSON.stringify(items);
  assert.ok(text.length > 10 * 1024 * 1024);
  const expectedSha = crypto.createHash('sha256').update(text).digest('hex');
  let reads = 0;
  const proxied = new Proxy(items, { get(t, k, r) { if (typeof k === 'string' && /^\d+$/.test(k)) reads += 1; return Reflect.get(t, k, r); } });
  withSpy((seen) => {
    const rec = write(proxied);
    assert.ok(rec, 'record written');
    assert.ok(rec.payload_preview.startsWith('[{"note":"token [REDACTED'), rec.payload_preview);
    assert.ok(!rec.payload_preview.includes(KEY.slice(4)));
    assert.ok(rec.payload_preview.length <= 120);
    assert.equal(rec.payload_sha256, expectedSha);
    // JSON.stringify reads every item once for the hash; the preview walk adds a few hundred at most.
    assert.ok(reads - items.length < 2000, 'extra item reads: ' + (reads - items.length));
    // Text handed to the redaction engine: a few budgets, not the payload.
    assert.ok(seen.chars < 4 * 64 * 1024, 'chars redacted: ' + seen.chars);
  });
});

test('a 20 MB string inside an object is cut to the budget before it is redacted', () => {
  const payload = { out: 'run ' + KEY + ' ' + 'z'.repeat(20 * 1024 * 1024), after: 'never read' };
  withSpy((seen) => {
    const rec = write(payload);
    assert.ok(rec.payload_preview.startsWith('{"out":"run [REDACTED'), rec.payload_preview);
    assert.ok(!rec.payload_preview.includes(KEY.slice(4)));
    assert.ok(seen.chars < 4 * 64 * 1024, 'chars redacted: ' + seen.chars);
  });
});

test('a key block that starts in the preview and ends inside the lookahead is matched whole', () => {
  const line = 'TUlJRXZRSUJBREFOQmdrcWhraUc5dzBCQVFFRkFBU0NCS2N3Z2dTakFnRUFBb0lCQVFDN';
  const block = '-----BEGIN PRIVATE KEY-----\n' + Array.from({ length: 100 }, () => line).join('\n') + '\n-----END PRIVATE KEY-----';
  const payload = [{ key: block }, 'w'.repeat(5 * 1024 * 1024)];
  const rec = write(payload);
  assert.ok(!rec.payload_preview.includes(line.slice(0, 20)), rec.payload_preview);
});

test('an object with one 10 MB key: the key is cut before it is written, the preview stays bounded', () => {
  const payload = { ['k'.repeat(10 * 1024 * 1024)]: 'v', after: 1 };
  const realStringify = JSON.stringify;
  let biggest = 0;
  JSON.stringify = function (v, ...rest) {
    // The whole payload is serialised once for the hash; look at the string arguments only (keys and values).
    if (typeof v === 'string' && v.length > biggest) biggest = v.length;
    return realStringify.call(this, v, ...rest);
  };
  let rec;
  try { rec = write(payload); } finally { JSON.stringify = realStringify; }
  assert.ok(rec.payload_preview.startsWith('{"kkkk'), rec.payload_preview.slice(0, 20));
  assert.ok(rec.payload_preview.length <= 120);
  assert.ok(biggest <= 64 * 1024, 'longest string written on its own: ' + biggest);
});

test('an object with 200000 keys: Object.keys is not used on it and the walk stops at the budget', () => {
  const payload = {};
  for (let i = 0; i < 200000; i++) payload['key_' + i] = 'v' + i;
  const realKeys = Object.keys;
  let keyCalls = 0;
  Object.keys = function (o) { if (o === payload) keyCalls += 1; return realKeys.call(this, o); };
  let reads = 0;
  const proxied = new Proxy(payload, { get(t, k, r) { if (typeof k === 'string' && k.startsWith('key_')) reads += 1; return Reflect.get(t, k, r); } });
  let rec;
  try { rec = write(proxied); } finally { Object.keys = realKeys; }
  assert.ok(rec.payload_preview.startsWith('{"key_0":"v0","key_1":"v1"'), rec.payload_preview);
  assert.ok(rec.payload_preview.length <= 120);
  assert.equal(keyCalls, 0);
  // The hash serialises every value once; the preview walk reads a few thousand at most.
  assert.ok(reads - 200000 < 10000, 'extra reads: ' + (reads - 200000));
});
