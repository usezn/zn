'use strict';
// A bare `key=<value>` and a Bearer token shorter than 20 characters are masked in output, in the redactor and in
// the scrubber engine. Minimum value length: 8 characters, no spaces. A key= value needs a letter and a digit and is
// not a placeholder; a Bearer token of 8 to 19 characters needs a digit (a word of letters is prose).
// Every value is invented.

const test = require('node:test');
const assert = require('node:assert');

const { redactSecrets } = require('../lib/rules');
const engine = require('../lib/scrub/engine');

const FAKE_VALUE = 'Zq7' + 'Rk2' + 'Lm9' + 'Xv4' + 'Tp6';
const FAKE_SHORT = 'Zq7' + 'Rk2' + 'Lm9';
const redact = (s) => redactSecrets(s).sanitized;
const spanTypes = (s) => engine.scan(s, { exact: false, pii: false }).map((x) => x.type);

test('a bare key= value is masked in the redactor and the scrubber', () => {
  for (const text of ['key=' + FAKE_VALUE, 'curl -d key=' + FAKE_VALUE + ' https://example.com/x', 'x --key=' + FAKE_VALUE,
    'token=' + FAKE_VALUE, 'secret=' + FAKE_VALUE, 'a=1&secret=' + FAKE_VALUE + '&user=a']) {
    const out = redact(text);
    assert.ok(!out.includes(FAKE_VALUE), text + ' -> ' + out);
    assert.ok(out.includes('[REDACTED_SECRET]'), out);
    assert.ok(spanTypes(text).length > 0, 'scrubber finds a span in: ' + text);
  }
  assert.strictEqual(redact('curl -d key=' + FAKE_VALUE + ' h'), 'curl -d key=[REDACTED_SECRET] h');
});

test('key= keeps benign values readable', () => {
  for (const text of ['key=value', 'key=my_key_name', 'key=12345678', 'key=abcdefghij', 'key=short1', 'token=${TOKEN_VALUE1}',
    'key=$API_KEY_1', 'key=<your-key-1234>', 'key=YOUR_KEY_HERE_123', 'monkey=Zq7Rk2Lm9Xv4', 'a.key=Zq7Rk2Lm9Xv4',
    'the key=value pair', 'key = Zq7Rk2Lm9Xv4', 'key=https://example.com/a1b2c3d4']) {
    assert.strictEqual(redact(text), text, text);
    // monkey= and a.key= are found by the scrubber's older keyed rules, not by the bare key rule
    if (!/monkey=|a\.key=/.test(text)) assert.strictEqual(spanTypes(text).filter((t) => t === 'SECRET').length, 0, 'scrubber leaves: ' + text);
  }
});

test('a Bearer token shorter than 20 characters is masked', () => {
  for (const text of ['Bearer ' + FAKE_SHORT, 'Authorization: Bearer ' + FAKE_VALUE, "curl -H 'Bearer " + FAKE_SHORT + "' h"]) {
    const out = redact(text);
    assert.ok(out.includes('[REDACTED_BEARER_TOKEN]'), text + ' -> ' + out);
    assert.ok(!out.includes(FAKE_SHORT), out);
    assert.ok(spanTypes(text).includes('BEARER_TOKEN'), 'scrubber finds a Bearer span in: ' + text);
  }
});

test('Bearer in prose and references stay readable', () => {
  for (const text of ['Bearer authentication', 'Bearer credentials are sent in a header', 'use a bearer token', 'Bearer token',
    'Bearer $TOKEN1234', 'Bearer ${TOKEN_1234}', 'Bearer __ZN_GITHUB_TOKEN__', 'Bearer abcdefghij', 'Bearer short1', 'Bearer YOUR_TOKEN_123',
    'Bearer 12345678']) {
    assert.strictEqual(redact(text), text, text);
    assert.ok(!spanTypes(text).includes('BEARER_TOKEN'), 'scrubber leaves: ' + text);
  }
});

test('an elided Bearer token stays readable', () => {
  for (const text of ['Bearer abc123...', 'Authorization: Bearer abc123def...']) {
    assert.strictEqual(redact(text), text, text);
    assert.ok(!spanTypes(text).includes('BEARER_TOKEN'), 'scrubber leaves: ' + text);
  }
});
