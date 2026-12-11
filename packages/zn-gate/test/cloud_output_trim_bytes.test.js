'use strict';

// zn-gate stats: these tests must never count into the real ~/.zn/stats.json.
process.env.ZN_STATS = 'off';

// trimToBytes and cloudSample (lib/hooks/cloud_output.js) cap the tool output sample sent to the cloud check at a
// byte budget of 16 KiB: the first 12 KiB, a cut marker, and the end. These tests cover the edges of that budget.
// Nothing here reaches the network: both functions are pure.

const test = require('node:test');
const assert = require('node:assert/strict');
const { trimToBytes, cloudSample } = require('../lib/hooks/cloud_output');

const BUDGET = 16 * 1024;
const HEAD = 12 * 1024;
const MARK = '\n[...]\n';

const bytes = (s) => Buffer.byteLength(s, 'utf8');

/* The text survives a UTF-8 round trip unchanged and holds no replacement character: no character was split. */
function assertWholeCharacters(out) {
  assert.ok(!out.includes('�'), 'a replacement character means a split character');
  assert.equal(Buffer.from(out, 'utf8').toString('utf8'), out);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out), 'no lone surrogate');
}

/* Splits a trimmed text at the marker and checks the head is a prefix and the tail a suffix of the input. */
function splitCut(input, out) {
  const at = out.indexOf(MARK);
  assert.ok(at > 0, 'the text was cut');
  const head = out.slice(0, at);
  const tail = out.slice(at + MARK.length);
  assert.ok(input.startsWith(head), 'the head is the start of the input');
  assert.ok(input.endsWith(tail), 'the tail is the end of the input');
  return { head, tail };
}

test('trimToBytes: ASCII over the budget keeps exactly 12 KiB of head and fills the budget', () => {
  const input = 'a'.repeat(HEAD) + 'b'.repeat(30000) + 'c'.repeat(8 * 1024);
  const out = trimToBytes(input);
  assert.equal(bytes(out), BUDGET);
  const { head, tail } = splitCut(input, out);
  assert.equal(head, 'a'.repeat(HEAD));
  assert.equal(tail, 'c'.repeat(BUDGET - HEAD - bytes(MARK)));
});

test('trimToBytes: ASCII one byte over the budget is cut, at the budget it is not', () => {
  const at = 'x'.repeat(BUDGET);
  assert.equal(trimToBytes(at), at);
  const over = 'x'.repeat(BUDGET + 1);
  const out = trimToBytes(over);
  assert.notEqual(out, over);
  assert.ok(bytes(out) <= BUDGET);
  splitCut(over, out);
});

for (const [name, ch] of [['2-byte', 'é'], ['3-byte', '€'], ['4-byte', '\u{1F600}']]) {
  for (const shift of [0, 1, 2, 3]) {
    test(`trimToBytes: ${name} characters shifted by ${shift} byte(s) are never split at either cut`, () => {
      // The ASCII padding moves the head and tail cuts to every position inside a multi-byte character.
      const input = 'p'.repeat(shift) + ch.repeat(Math.ceil((BUDGET * 3) / bytes(ch))) + 'q'.repeat(shift);
      const out = trimToBytes(input);
      assert.ok(bytes(out) <= BUDGET, 'kept ' + bytes(out) + ' bytes');
      assertWholeCharacters(out);
      const { head, tail } = splitCut(input, out);
      // A partial character at a cut is dropped, so less than one character's bytes is lost at each edge.
      assert.ok(bytes(head) <= HEAD && bytes(head) > HEAD - bytes(ch), 'head ' + bytes(head));
      assert.ok(bytes(out) > BUDGET - 2 * bytes(ch), 'kept ' + bytes(out));
      assertWholeCharacters(head);
      assertWholeCharacters(tail);
    });
  }
}

test('trimToBytes: the budget is counted in bytes, not characters', () => {
  // 6,000 characters, but 18,000 bytes: over the budget, so it is cut.
  const input = '€'.repeat(6000);
  assert.ok(input.length < BUDGET && bytes(input) > BUDGET);
  const out = trimToBytes(input);
  assert.ok(bytes(out) <= BUDGET);
  assertWholeCharacters(out);
  splitCut(input, out);
});

test('trimToBytes: an empty text (zero bytes) stays empty', () => {
  assert.equal(trimToBytes(''), '');
});

test('trimToBytes: a text under the budget is returned unchanged', () => {
  for (const input of ['ok', 'café €5 \u{1F600}', 'line one\nline two\n', '\u{1F600}'.repeat(BUDGET / 4)]) {
    assert.ok(bytes(input) <= BUDGET);
    assert.equal(trimToBytes(input), input);
  }
});

test('cloudSample: an empty tool output gives an empty sample', () => {
  assert.equal(cloudSample(''), '');
});

test('cloudSample: a short fake tool output is redacted and otherwise kept whole', () => {
  const output = [
    '$ ./deploy-check --host build.example.test',
    'connecting to 192.0.2.10 ... ok',
    'notify: ops-team@example.com',
    'payment fixture card 4111111111111111 accepted',
    'status: café €0.00 \u{1F600} done',
  ].join('\n');
  const out = cloudSample(output);
  assert.equal(typeof out, 'string');
  assert.ok(out.includes('[EMAIL]') && !out.includes('ops-team@example.com'));
  assert.ok(out.includes('[CARD]') && !out.includes('4111111111111111'));
  // IPv4 addresses are not replaced; the rest of the text is kept as is.
  assert.ok(out.includes('connecting to 192.0.2.10 ... ok'));
  assert.ok(out.startsWith('$ ./deploy-check --host build.example.test\n'));
  assert.ok(out.endsWith('status: café €0.00 \u{1F600} done'));
  assert.ok(!out.includes(MARK));
});

test('cloudSample: a long multi-byte fake tool output fits the budget with whole characters and both ends kept', () => {
  const row = (i) => `row ${i}: naïve résumé €${i} \u{1F600}\n`;
  let output = 'BEGIN report for user@example.com\n';
  for (let i = 0; i < 4000; i++) output += row(i);
  output += 'END report';
  assert.ok(bytes(output) > BUDGET * 4);
  const out = cloudSample(output);
  assert.equal(typeof out, 'string');
  assert.ok(bytes(out) <= BUDGET, 'sent ' + bytes(out));
  assertWholeCharacters(out);
  assert.ok(out.includes(MARK));
  assert.ok(out.startsWith('BEGIN report for [EMAIL]\n'));
  assert.ok(out.endsWith('END report'));
  assert.ok(!out.includes('user@example.com'));
});
