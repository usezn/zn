'use strict';
/**
 * Provider keys cut by one line break (LF or CRLF) where one piece is shorter than a wrapped line.
 * The same cases run in Python (tests/test_scrubber_split_line_keys.py). Every key is fictitious and built at
 * run time from a public prefix and a deterministic body.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets } = require('../lib/rules');

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const HEX = '0123456789abcdef';

function body(n, alphabet = ALNUM) {
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[(i * 7 + 3) % alphabet.length];
  return s;
}

// [name, key, offset of the body]: one per prefix family the line-break join covers.
const KEYS = [
  ['aws AKIA', 'AKIA' + body(16, UPPER), 4],
  ['aws ASIA', 'ASIA' + body(16, UPPER), 4],
  ['github', 'ghp_' + body(36), 4],
  ['github fine-grained', 'github_pat_' + body(22) + '_' + body(59), 11],
  ['gitlab', 'glpat-' + body(20), 6],
  ['stripe', 'sk_' + 'test_' + body(24), 8],
  ['google api', 'AIza' + body(35), 4],
  ['google oauth', 'GOCSPX-' + body(28), 7],
  ['huggingface', 'hf_' + body(34), 3],
  ['npm', 'npm_' + body(36), 4],
  ['sendgrid', 'SG.' + body(22) + '.' + body(43), 3],
  ['twilio', 'SK' + body(32, HEX), 2],
  ['mailgun', 'key-' + body(32, HEX), 4],
  ['shopify', 'shpat_' + body(32, HEX), 6],
  ['digitalocean', 'dop_v1_' + body(64, HEX), 7],
  ['linear', 'lin_api_' + body(40), 8],
  ['databricks', 'dapi' + body(32, HEX), 4],
  ['newrelic', 'NRAK-' + body(27, UPPER), 5],
  ['groq', 'gsk_' + body(52), 4],
  ['xai', 'xai-' + body(80), 4],
  ['replicate', 'r8_' + body(37), 3],
  ['square', 'EAAA' + body(60), 4],
  ['zn', 'zn_' + body(48, HEX), 3],
  ['openai hex', 'sk-' + body(32, HEX), 3],
];

// The first 8 characters of the key body still readable in out, or ''.
function leftover(key, off, out) {
  const secret = key.slice(off);
  for (let i = 0; i + 8 <= secret.length; i++) {
    if (out.includes(secret.slice(i, i + 8))) return secret.slice(i, i + 8);
  }
  return '';
}

const redact = (text) => redactSecrets(text).sanitized;

test('the shortest case is redacted', () => {
  assert.equal(redact('AKIA' + 'FAKE'.repeat(3) + 'FAK' + '\n' + 'E'), '[REDACTED_AWS_KEY]');
});

test('a CRLF break is redacted', () => {
  assert.equal(redact('AKIA' + 'FAKE'.repeat(3) + 'FAK' + '\r\n' + 'E'), '[REDACTED_AWS_KEY]');
});

test('a key that ends a sentence keeps the full stop', () => {
  assert.equal(redact('Rotate AKIA' + body(15, UPPER) + '\nZ. Then deploy.'), 'Rotate [REDACTED_AWS_KEY]. Then deploy.');
});

test('each prefix split near the end and near the start', () => {
  for (const [name, key, off] of KEYS) {
    // A one-character last line, a short last line, and a short first line (the prefix plus a few characters).
    for (const cut of [key.length - 1, key.length - 5, off + 3]) {
      for (const brk of ['\n', '\r\n']) {
        const out = redact('value ' + key.slice(0, cut) + brk + key.slice(cut) + ' end');
        const where = `${name} cut ${cut} ${JSON.stringify(brk)}: ${out}`;
        assert.equal(leftover(key, off, out), '', where);
        assert.ok(out.startsWith('value [REDACTED'), where);
        assert.ok(out.endsWith(' end'), where);
      }
    }
  }
});

test('an escaped line break', () => {
  // A literal backslash-n (or backslash-r backslash-n), as in a JSON string or a log line.
  for (const [name, key, off] of KEYS) {
    for (const cut of [key.length - 1, off + 3]) {
      for (const brk of ['\\n', '\\r\\n']) {
        const out = redact('{"note": "value ' + key.slice(0, cut) + brk + key.slice(cut) + ' end"}');
        const where = `${name} cut ${cut} ${brk}: ${out}`;
        assert.equal(leftover(key, off, out), '', where);
        assert.ok(out.endsWith(' end"}'), where);
      }
    }
  }
});

test('the escaped shortest case', () => {
  assert.equal(redact('AKIA' + 'FAKE'.repeat(3) + 'FAK' + '\\n' + 'E'), '[REDACTED_AWS_KEY]');
});

test('escaped prose is left alone', () => {
  for (const text of [
    '{"log": "sample id AKIAFAKEFAKEFAKE\\nand the rest"}',
    '{"log": "Ends with AKIAEXAMPLE\\nNext line\\n- ghp_\\n- item"}',
    'C:\\new\\sk-temp\\notes.txt',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('an open-ended key in many escaped pieces is not cut short', () => {
  // Joining only the first two pieces of a longer key would leave the rest readable and keep the assignment rule
  // from redacting the whole value.
  const key = 'sk-ant-' + 'api03-' + body(93, ALNUM + '-_');
  const pieces = [];
  for (let i = 0; i < key.length; i += 21) pieces.push(key.slice(i, i + 21));
  const out = redact("export SERVICE_TOKEN='" + pieces.join('\\n') + "'\nrun-deploy --now\n");
  assert.equal(leftover(key, 7, out), '', out);
});

test('a quote join', () => {
  // A string closed and the next one opened with the same quote: over a line break, with a +, or both.
  const joins = ['"\n"', "'\n'", '"\r\n"', '"+"', "' + '", '" +\n  "', '"\n  + "'];
  for (const [name, key, off] of KEYS) {
    for (const cut of [key.length - 1, off + 3]) {
      for (const join of joins) {
        const q = join[0];
        const out = redact('key = ' + q + key.slice(0, cut) + join + key.slice(cut) + q + '\n');
        const where = `${name} cut ${cut} ${JSON.stringify(join)}: ${out}`;
        assert.equal(leftover(key, off, out), '', where);
        assert.ok(out.startsWith('key = ' + q + '[REDACTED'), where);
      }
    }
  }
});

test('the quote join shortest case', () => {
  assert.equal(redact('AKIA' + 'FAKE'.repeat(3) + 'FAK' + '"\n"' + 'E'), '[REDACTED_AWS_KEY]');
});

test('quoted text that is not a split key is left alone', () => {
  for (const text of [
    '{"id": "AKIAFAKEFAKEFAKE"\n"name": "E"}',
    '"sample AKIAFAKEFAKEFAKE"\n"and the rest"',
    'url = "ghp_" + token',
    'msg = "sk-" + "proj"',
    // Different quotes do not make one string.
    'AKIA' + 'FAKE'.repeat(3) + 'FAK' + '"\n\'' + 'E',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('tab and Unicode spaces', () => {
  // One tab, no-break space, line separator or paragraph separator between the pieces.
  for (const [name, key, off] of KEYS) {
    for (const cut of [key.length - 1, off + 3]) {
      for (const sep of ['\t', '\u00a0', '\u2028', '\u2029']) {
        const out = redact('value ' + key.slice(0, cut) + sep + key.slice(cut) + ' end');
        const where = `${name} cut ${cut} ${sep.charCodeAt(0).toString(16)}: ${out}`;
        assert.equal(leftover(key, off, out), '', where);
        assert.ok(out.endsWith(' end'), where);
      }
    }
  }
});

test('columns and spaced prose are left alone', () => {
  for (const text of [
    'id\tAKIAFAKEFAKEFAKE\tname\tE',
    'sample AKIAEXAMPLE\u00a0and\u00a0more',
    'token ghp_' + body(20) + '\u2028was rotated',
    '- AKIA\t- ASIA\u2029* sk-\u00a0proj',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('an Azure account key', () => {
  const key = body(86, ALNUM + '+/') + '==';
  assert.equal(redact('AccountKey=' + key.slice(0, 80) + '\n' + key.slice(80)), 'AccountKey=[REDACTED_AZURE_STORAGE_KEY]');
});

test('prose after a key-like word is left alone', () => {
  for (const text of [
    'The sample id AKIAFAKEFAKEFAKE\nand the rest of the paragraph.',
    'Ends with AKIAEXAMPLE\nNext line of prose here.',
    'token ghp_' + body(20) + '\nwas rotated yesterday.',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('a markdown list is left alone', () => {
  const text = '- ghp_\n- item one\n- AKIA\n- ASIA\n* sk-\n* proj\n1. hf_\n2. done';
  assert.equal(redact(text), text);
});

test('a complete key does not take the next line', () => {
  assert.equal(redact('AKIA' + body(16, UPPER) + '\nOK'), '[REDACTED_AWS_KEY]\nOK');
  assert.equal(redact('ghp_' + body(36) + '\nrun'), '[REDACTED_GITHUB_TOKEN]\nrun');
});

test('an assignment on the next line is not joined', () => {
  const text = 'AKIA' + body(15, UPPER) + '\nE=1';
  assert.equal(redact(text), text);
});

test('base64 wrapped at 76 characters is handled as unbroken', () => {
  const blob = Buffer.from(Array.from({ length: 768 }, (_, i) => i % 256)).toString('base64');
  const lines = [];
  for (let i = 0; i < blob.length; i += 76) lines.push(blob.slice(i, i + 76));
  const wrapped = lines.join('\n');
  assert.equal(redact(blob), blob);
  assert.equal(redact(wrapped), wrapped);
});

// Fictitious dotenv values (from the scrubber fuzz corpus) that the generic assignment rule judges a name rather than a
// secret, so before the fix the spaced view redacted them only up to the zero-width character.
const DOTENV_VALUES = [
  ['digitalocean', 'dor_v1_' + '0000a9c9065e942faa7efe0b1634fe1666b0390b7397c6bfcd816936cd371739'],
  ['shopify', 'shpca_' + '0812f44a2573d57733e50014c0000229'],
  ['zn', 'zn_' + 'f719ea1da27afbcca57c60caf7650dcd74fcd34e9000047a'],
  ['github', 'ghp_' + body(36)],
];
const INVISIBLES = ['​', '‌', '‍', '⁠', '﻿'];

test('a dotenv value split by a zero-width space is redacted whole', () => {
  for (const [name, key] of DOTENV_VALUES) {
    for (const cut of [key.length - 8, key.length - 4, key.length - 1, Math.floor(key.length / 2)]) {
      const text = 'DEBUG=1\nSERVICE_TOKEN=' + key.slice(0, cut) + '​' + key.slice(cut) + '\nREGION=eu-west-1\n';
      const out = redact(text);
      assert.match(out.split('\n')[1], /^SERVICE_TOKEN=\[REDACTED_[A-Z_]+\]$/, `${name} cut at ${cut}`);
      assert.ok(out.endsWith('\nREGION=eu-west-1\n'), `${name} cut at ${cut}`);
    }
  }
});

test('a dotenv value split by each zero-width character is redacted whole', () => {
  const key = DOTENV_VALUES[0][1];
  for (const zw of INVISIBLES) {
    const text = 'SERVICE_TOKEN=' + key.slice(0, -6) + zw + key.slice(-6);
    assert.match(redact(text), /^SERVICE_TOKEN=\[REDACTED_[A-Z_]+\]$/, zw.charCodeAt(0).toString(16));
  }
});

test('text after a split dotenv value is redacted as without the split', () => {
  const key = DOTENV_VALUES[0][1];
  for (const tail of ['. Then restart.', ' # rotated', '\nNEXT=1']) {
    const split = 'SERVICE_TOKEN=' + key.slice(0, -6) + '​' + key.slice(-6) + tail;
    // The label may differ (generic or provider); what is redacted must not.
    const label = (s) => s.replace(/\[REDACTED_[A-Z_]+\]/g, '[R]');
    assert.equal(label(redact(split)), label(redact('SERVICE_TOKEN=' + key + tail)), JSON.stringify(tail));
  }
});

test('a zero-width space after a normal word is unchanged', () => {
  for (const text of ['hello​world', 'Use the api​ key setting.', 'NAME=value​next\nDEBUG=1',
    'see the docs​.', 'token​_name = config.get(name)']) {
    assert.equal(redact(text), text);
  }
});
