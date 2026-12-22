'use strict';
// Text serialised as JSON (the evidence preview of a tool call's arguments): a secret that starts a line or
// follows a tab is preceded by the two characters of the escape, so it must still be redacted. Fake values
// only. The Python package reads the same fixture (tests/test_redact_json_escape.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactSecrets } = require('../lib/rules');
const evidence = require('../lib/evidence');

const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'redact_json_escape_cases.json'), 'utf8'));

for (const c of FIX.cases) {
  test(`redactSecrets masks it: ${c.name}`, () => {
    const out = redactSecrets(c.input).sanitized;
    assert.ok(!out.includes(c.secret), out);
    assert.ok(out.includes(c.keep), out);
    assert.ok(out.includes('[REDACTED_'), out);
  });
}

for (const c of FIX.negatives) {
  test(`redactSecrets leaves it alone: ${c.name}`, () => {
    assert.equal(redactSecrets(c.input).sanitized, c.input);
  });
}

function previewsOf(payloads) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-json-'));
  try {
    const file = path.join(dir, 'evidence.jsonl');
    return payloads.map((payload) => evidence.logEvidence(
      { agent: 'test', phase: 'tool-call', tool_name: 'x', payload, verdict: 'allow' }, file, { lockWaitMs: 500, noStats: true },
    ).payload_preview);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the evidence preview of an object payload and of its JSON text hides a secret at the start of a line', () => {
  const key = 'AKIAIOSFODNN7EXAMPLE';
  const obj = { text: 'line one\n' + key, nested: { list: ['x\n' + key] } };
  for (const preview of previewsOf([obj, JSON.stringify(obj), { a: 'b\n' + key }])) {
    assert.ok(!preview.includes(key), preview);
    assert.ok(preview.includes('[REDACTED_AWS_KEY]'), preview);
  }
});

test('the hash of the payload is still the hash of the unredacted JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-json-'));
  try {
    const obj = { text: 'line one\nAKIAIOSFODNN7EXAMPLE' };
    const rec = evidence.logEvidence({ agent: 'test', phase: 'tool-call', tool_name: 'x', payload: obj, verdict: 'allow' },
      path.join(dir, 'evidence.jsonl'), { lockWaitMs: 500, noStats: true });
    const want = require('crypto').createHash('sha256').update(JSON.stringify(obj)).digest('hex');
    assert.equal(rec.payload_sha256, want);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a colored secret at the start of a line of JSON text is masked', () => {
  // The color code is inside or in front of the key, and the line break is written as an escape.
  const key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  for (const value of ['x\n\x1b[31m' + key + '\x1b[0m', 'x\n' + key.slice(0, 9) + '\x1b[1m' + key.slice(9), 'x\t' + key.slice(0, 9) + '\u200b' + key.slice(9)]) {
    const text = JSON.stringify({ text: value });
    for (const out of [redactSecrets(text).sanitized, ...previewsOf([{ text: value }, text])]) {
      assert.ok(!out.includes(key.slice(0, 9)) && !out.includes(key.slice(9)), out);
      assert.ok(out.includes('[REDACTED_'), out);
    }
  }
});
