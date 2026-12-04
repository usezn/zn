'use strict';
/**
 * Lower-case secrets with an unknown prefix, assigned to a secret-named key.
 *
 * A value such as a prefix plus lower-case hex, or plus lower-case letters and
 * digits, has the shape of a snake_case name. It is a secret when one of its
 * parts is long and random, and a name when every part reads as a word. The
 * values are random and fictitious, built at run time from a fixed seed; the
 * Python tests (tests/test_scrubber_lowercase_values.py) use the same shapes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/rules');
const { mulberry32 } = require('./fixtures/fake_secrets.js');

const SEED = 20261204;
const HEX = '0123456789abcdef';
const LOWER_ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SHAPES = [
  ['shpca_', HEX, 32],
  ['dor_v1_', HEX, 64],
  ['zn_', HEX, 48],
  ['tok_', LOWER_ALNUM, 40],
];
const NAMES = [
  'my_long_variable_name',
  'get_user_by_id',
  'test_parse_config_file',
  'load_settings_from_environment',
  'sha256withrsaencryption_name',
  'deadbeef_handler',
  'build_cache_v2_for_python311',
  'redact_secrets_in_tool_results',
];

function values() {
  const rnd = mulberry32(SEED);
  const out = [];
  for (const [prefix, alphabet, n] of SHAPES) {
    for (let i = 0; i < 200; i++) {
      let body = '';
      for (let j = 0; j < n; j++) body += alphabet[Math.floor(rnd() * alphabet.length)];
      out.push(prefix + body);
    }
  }
  return out;
}

const redacted = (text) => R.redactSecrets(text).sanitized;

// A random draw can read as words now and then (for example a 40-character
// body with digits in fewer than three places); allow one in 200 per shape.
test('random lower-case values are secrets', () => {
  const missed = values().filter((v) => R.isNonSecretValue(v));
  assert.ok(missed.length <= SHAPES.length, missed.join(' '));
});

test('random lower-case values are redacted after a secret name', () => {
  const leaked = values().filter((v) => {
    const out = redacted('MY_SERVICE_TOKEN=' + v);
    return out.includes(v) || !out.includes('[REDACTED_');
  });
  assert.ok(leaked.length <= SHAPES.length, leaked.join(' '));
});

for (const name of NAMES) {
  test(`snake_case name stays: ${name}`, () => {
    assert.equal(R.isNonSecretValue(name), true);
    const text = 'MY_SERVICE_TOKEN=' + name;
    assert.equal(redacted(text), text);
  });
}

for (const [part, randomPart] of [
  ['3f9a0c7be21d4856', true],
  ['aaaaaaaa11111111', false],
  ['1234567890123456', false],
  ['k3x9q2m7v8w1z4p6r5t0', true],
  ['sha256withrsaencryption', false],
  ['environment', false],
]) {
  test(`identifier part ${part} ${randomPart ? 'is' : 'is not'} random`, () => {
    assert.equal(R.isNonSecretValue('my_' + part), !randomPart);
  });
}
