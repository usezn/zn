'use strict';
/**
 * A key right after a diff marker ('+' added line, '-' removed line) is redacted like the same key
 * without the marker. The same cases run in Python (tests/test_scrubber_diff_marker_keys.py). Every key
 * is fictitious and built at run time from a public prefix and a deterministic body.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets } = require('../lib/rules');
const { scan } = require('../lib/scrub/engine');

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const HEX = '0123456789abcdef';
const DIGITS = '0123456789';

function body(n, alphabet = ALNUM, step = 7) {
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[(i * step + 3) % alphabet.length];
  return s;
}

// [name, key]: the providers whose bare key was left whole behind a marker.
const KEYS = [
  ['azure storage', 'AccountKey=' + body(86, ALNUM + '+/') + '=='],
  ['postman', 'PMAK-' + body(24, HEX) + '-' + body(34, HEX)],
  ['sendgrid', 'SG.' + body(22) + '.' + body(43)],
  ['dynatrace', 'dt0c01.' + body(24) + '.' + body(64)],
  ['grafana', 'glsa_' + body(32) + '_' + body(8, HEX)],
  ['notion', 'ntn_' + body(11, DIGITS) + body(35)],
  ['brevo', 'xkeysib-' + body(64, HEX) + '-' + body(16)],
];

// A 20-character run from the middle of the key must not survive.
const probe = (key) => key.slice(key.length >> 1, (key.length >> 1) + 20);

for (const [name, key] of KEYS) {
  for (const marker of ['+', '-']) {
    test('diff marker ' + marker + ' then bare key: ' + name, () => {
      const out = redactSecrets(marker + key).sanitized;
      assert.ok(!out.includes(probe(key)), out);
      const multi = redactSecrets('@@ -1,2 +1,2 @@\n context\n' + marker + key + '\n context\n').sanitized;
      assert.ok(!multi.includes(probe(key)), multi);
    });
    test('diff marker ' + marker + ' then assignment: ' + name, () => {
      for (const prefix of ['TOKEN=', 'export TOKEN=', '  TOKEN=']) {
        const out = redactSecrets('--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n' + marker + prefix + key + '\n').sanitized;
        assert.ok(!out.includes(probe(key)), out);
      }
    });
  }
}

// A key of the documented length but not the provider's exact alphabet: only the assignment rules see it.
test('diff marker then assignment of a long random value', () => {
  const value = 'PMAK-' + body(59, ALNUM, 11);
  const redacted = (text) => {
    let out = text;
    for (const s of scan(text).sort((a, b) => b.start - a.start)) out = out.slice(0, s.start) + '#' + out.slice(s.end);
    return !out.includes(probe(value));
  };
  for (const line of [
    'TOKEN=' + value, '+TOKEN=' + value, '-TOKEN=' + value, '+  TOKEN=' + value,
    '+export TOKEN=' + value, '+token: ' + value, '-token: ' + value, '+API_KEY=' + value,
  ]) {
    assert.ok(redacted('API=1\n' + line + '\n'), line);
  }
});

test('diff marker then placeholders stay readable', () => {
  const lines = [
    '-TOKEN=$' + 'SOME_TOKEN_VARIABLE',
    '+TOKEN=changeme-changeme-changeme',
    '+token: ${TOKEN_FROM_ENV}',
    '-PMAK-' + '0'.repeat(24) + '-' + '0'.repeat(34),
    '+ntn_' + '0'.repeat(46),
    '-- an option list item',
    '--ntn_ is a prefix',
  ];
  for (const line of lines) {
    assert.equal(redactSecrets(line).sanitized, line, line);
    assert.deepEqual(scan(line), [], line);
  }
});
