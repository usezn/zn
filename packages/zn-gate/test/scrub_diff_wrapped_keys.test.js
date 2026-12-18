'use strict';
/**
 * A key wrapped over two added ('+') or two removed ('-') diff lines is redacted like the same key
 * wrapped over plain lines: the marker of the second line is read as part of the line break. The same
 * cases run in Python (tests/test_scrubber_diff_wrapped_keys.py) and in Rust (split_keys.rs). Every key
 * is fictitious and built at run time from a public prefix and a deterministic body.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets } = require('../lib/rules');
const { scan } = require('../lib/scrub/engine');

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const HEX = '0123456789abcdef';

function body(n, alphabet = ALNUM, step = 7) {
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[(i * step + 3) % alphabet.length];
  return s;
}

// [name, key, prefix length]: fixed-length formats (the ones that leaked) and open-ended ones.
const KEYS = [
  ['aws', 'AKIA' + body(16, UPPER), 4],
  ['google', 'AIza' + body(35), 4],
  ['npm', 'npm_' + body(36), 4],
  ['shopify', 'shpat_' + body(32, HEX), 6],
  ['groq', 'gsk_' + body(52), 4],
  ['xai', 'xai-' + body(80), 4],
  ['sendgrid', 'SG.' + body(22) + '.' + body(43), 3],
  ['github', 'ghp_' + body(36), 4],
  ['gitlab', 'glpat-' + body(20), 6],
];

function shapes(a, b) {
  return [
    '--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n+TOKEN=' + a + '\n+' + b + '\n',
    '@@ -1,2 +0,0 @@\n-TOKEN=' + a + '\n-' + b + '\n',
    '@@ -1 +1,2 @@\n+  token = ' + a + '\n+  ' + b + '\n',
    '@@ -1 +1,2 @@\r\n+TOKEN=' + a + '\r\n+' + b + '\r\n',
    "@@ -1 +1,2 @@\n+x = '" + a + "\n+" + b + "'\n",
  ];
}

// No 8-character run of the key body survives, once markers, breaks and quotes are removed.
function leftover(key, prefix, out) {
  const flat = out.replace(/[\s"'+-]/g, '');
  const secret = key.slice(prefix).replace(/[-]/g, '');
  for (let i = 0; i + 8 <= secret.length; i++) if (flat.includes(secret.slice(i, i + 8))) return secret.slice(i, i + 8);
  return null;
}

function viaScan(text) {
  let out = text;
  for (const s of scan(text).sort((x, y) => y.start - x.start)) out = out.slice(0, s.start) + '#' + out.slice(s.end);
  return out;
}

for (const [name, key, prefix] of KEYS) {
  test('key wrapped over diff lines: ' + name, () => {
    for (const at of [prefix + 3, key.length >> 1, key.length - 4]) {
      for (const text of shapes(key.slice(0, at), key.slice(at))) {
        const out = redactSecrets(text).sanitized;
        assert.equal(leftover(key, prefix, out), null, JSON.stringify([at, text, out]));
        const scanned = viaScan(text);
        assert.equal(leftover(key, prefix, scanned), null, JSON.stringify([at, text, scanned]));
      }
    }
  });
}

test('diff lines that are not one token stay readable', () => {
  const texts = [
    '@@ -1 +1 @@\n-release_candidate_build_one\n+release_candidate_build_two\n',
    '--- a/configuration_file_name\n+++ b/configuration_file_name\n',
    '@@ -0,0 +1,2 @@\n+DATABASE_HOST=db.internal.example.com\n+DATABASE_PORT=5432\n',
    '- install the dependencies\n- run the test suite again\n',
    '@@ -1,2 +1,2 @@\n+AKIA is the prefix of an access key id\n+and the documentation explains it\n',
  ];
  for (const text of texts) {
    assert.equal(redactSecrets(text).sanitized, text, text);
    assert.deepEqual(scan(text), [], text);
  }
});
