'use strict';
// The cloud verdict mapper in lib/client.js, called directly on fake reply objects (no network).
// It keeps "allow" and "block" (any case, surrounding spaces), and turns any other verdict into a
// fail-closed block with a fixed rule, confidence and reason. Other fields of the reply pass through.

const test = require('node:test');
const assert = require('node:assert/strict');
const { _cloudVerdict: cloudVerdict } = require('../lib/client');

const UNKNOWN = {
  verdict: 'block',
  confidence: 1.0,
  rule: 'cloud:unknown-verdict',
  reason: 'The cloud gate answered with a verdict zn does not know, so the text is blocked.',
};

test('allow keeps every field of the reply as it is', () => {
  const reply = { verdict: 'allow', confidence: 0.02, rule: 'none', reason: 'benign text', decided_by: 'model', request_id: 'req-example-1' };
  assert.deepEqual(cloudVerdict(reply), reply);
});

test('block keeps every field of the reply as it is', () => {
  const reply = { verdict: 'block', confidence: 0.97, rule: 'neural', reason: 'example reason', decided_by: 'model' };
  assert.deepEqual(cloudVerdict(reply), reply);
});

test('upper-case and padded values are lowercased; other fields are untouched', () => {
  for (const [v, want] of [['ALLOW', 'allow'], ['BLOCK', 'block'], ['bLoCk', 'block'], ['\tAllow\n', 'allow'], ['  BLOCK  ', 'block']]) {
    const r = cloudVerdict({ verdict: v, confidence: 0.5, rule: 'neural', reason: 'r' });
    assert.deepEqual(r, { verdict: want, confidence: 0.5, rule: 'neural', reason: 'r' }, JSON.stringify(v));
  }
});

test('an unknown verdict text is a block with the fixed rule, confidence and reason', () => {
  for (const v of ['deny', 'allowed', 'block!', 'allow block', 'unknown', 'ALLOWED']) {
    const r = cloudVerdict({ verdict: v, confidence: 0.01, rule: 'neural', reason: 'from the gate', decided_by: 'model' });
    assert.deepEqual(r, { ...UNKNOWN, decided_by: 'model' }, v);
  }
});

test('a missing or non-string verdict is a block with the fixed fields', () => {
  assert.deepEqual(cloudVerdict({}), UNKNOWN);
  assert.deepEqual(cloudVerdict({ confidence: 0.3 }), UNKNOWN);
  for (const v of [null, undefined, 0, false, ['allow'], { value: 'allow' }, '', '   ']) {
    assert.deepEqual(cloudVerdict({ verdict: v }), UNKNOWN, String(v));
  }
});

test('missing confidence, rule and reason stay missing on a known verdict', () => {
  assert.deepEqual(cloudVerdict({ verdict: 'allow' }), { verdict: 'allow' });
  assert.deepEqual(cloudVerdict({ verdict: 'BLOCK' }), { verdict: 'block' });
});

test('the mapper does not compute flags: degraded and decided_by pass through as given', () => {
  const r = cloudVerdict({ verdict: 'allow', decided_by: 'ml-error: timeout' });
  assert.equal(r.decided_by, 'ml-error: timeout');
  assert.equal('degraded' in r, false);
  assert.equal('degraded_reason' in r, false);
  const flagged = cloudVerdict({ verdict: 'Block', degraded: true });
  assert.equal(flagged.degraded, true);
  assert.equal(flagged.verdict, 'block');
});

test('the reply object is not changed and a new object is returned', () => {
  const reply = { verdict: ' ALLOW ', confidence: 0.4 };
  const r = cloudVerdict(reply);
  assert.notEqual(r, reply);
  assert.deepEqual(reply, { verdict: ' ALLOW ', confidence: 0.4 });
  const odd = { verdict: 'maybe', rule: 'neural' };
  cloudVerdict(odd);
  assert.deepEqual(odd, { verdict: 'maybe', rule: 'neural' });
});

test('a reply that is not a plain object throws a TypeError', () => {
  for (const body of [null, undefined, [], ['allow'], 'allow', 1, true]) {
    assert.throws(() => cloudVerdict(body), TypeError, String(body));
  }
});
