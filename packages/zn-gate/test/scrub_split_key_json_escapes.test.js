'use strict';
/**
 * Provider keys cut inside a JSON string by an escaped break: the characters backslash-n, backslash-r backslash-n,
 * backslash-t, or a backslash-u escape of a no-break space, a line or paragraph separator or a zero-width character,
 * as they arrive in a tool result. The same cases run in Python (tests/test_scrubber_split_key_json_escapes.py).
 * Every key is fictitious and built at run time from a public prefix and a deterministic body.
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

// [name, key, offset of the body]: prefix families the break join covers.
const KEYS = [
  ['aws AKIA', 'AKIA' + body(16, UPPER), 4],
  ['github', 'ghp_' + body(36), 4],
  ['github fine-grained', 'github_pat_' + body(22) + '_' + body(59), 11],
  ['gitlab', 'glpat-' + body(20), 6],
  ['stripe', 'sk_' + 'test_' + body(24), 8],
  ['google api', 'AIza' + body(35), 4],
  ['huggingface', 'hf_' + body(34), 3],
  ['npm', 'npm_' + body(36), 4],
  ['twilio', 'SK' + body(32, HEX), 2],
  ['groq', 'gsk_' + body(52), 4],
  ['xai', 'xai-' + body(80), 4],
];

// Each break is the literal text that sits inside the JSON string (a backslash and a letter, not the control character).
const BREAKS = [
  ['escaped LF', '\\n'],
  ['escaped CRLF', '\\r\\n'],
  ['escaped tab', '\\t'],
  ['escaped no-break space', '\\u00a0'],
  ['escaped line separator', '\\u2028'],
  ['escaped paragraph separator', '\\u2029'],
  ['escaped zero-width space', '\\u200b'],
  ['escaped zero-width space, upper case', '\\u200B'],
  ['escaped LF inside a JSON string inside a JSON string', '\\\\n'],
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

test('a key cut by an escaped break inside a JSON string is redacted', () => {
  for (const [name, key, off] of KEYS) {
    for (const cut of [key.length - 1, key.length - 5, off + 3]) {
      for (const [bname, brk] of BREAKS) {
        const text = '{"output": "ran ' + key.slice(0, cut) + brk + key.slice(cut) + ' ok"}';
        const out = redact(text);
        const where = `${name} cut ${cut} ${bname}: ${out}`;
        assert.equal(leftover(key, off, out), '', where);
        assert.ok(out.startsWith('{"output": "ran [REDACTED'), where);
        assert.ok(out.endsWith(' ok"}'), where);
      }
    }
  }
});

test('the shortest case, cut by each escaped break', () => {
  for (const [bname, brk] of BREAKS) {
    assert.equal(redact('{"a": "AKIA' + 'FAKE'.repeat(3) + 'FAK' + brk + 'E"}'), '{"a": "[REDACTED_AWS_KEY]"}', bname);
  }
});

test('a key that ends a sentence keeps the full stop', () => {
  assert.equal(
    redact('{"o": "Rotate AKIA' + body(15, UPPER) + '\\nZ. Then deploy."}'),
    '{"o": "Rotate [REDACTED_AWS_KEY]. Then deploy."}',
  );
});

test('a complete key does not take what follows its escaped break', () => {
  assert.equal(redact('{"o": "' + 'AKIA' + body(16, UPPER) + '\\nOK"}'), '{"o": "[REDACTED_AWS_KEY]\\nOK"}');
  assert.equal(redact('{"o": "' + 'ghp_' + body(36) + '\\nrun"}'), '{"o": "[REDACTED_GITHUB_TOKEN]\\nrun"}');
});

test('escaped breaks in ordinary JSON text are left alone', () => {
  for (const text of [
    '{"o": "The sample id AKIAFAKEFAKEFAKE\\nand the rest of the paragraph."}',
    '{"o": "Ends with AKIAEXAMPLE\\nNext line of prose here."}',
    '{"o": "token ghp_' + body(20) + '\\nwas rotated yesterday."}',
    '{"o": "- ghp_\\n- item one\\n- AKIA\\n- ASIA\\n* sk-\\n* proj\\n1. hf_\\n2. done"}',
    '{"o": "AKIA' + body(15, UPPER) + '\\nE=1"}',
    '{"o": "Line one has words.\\nLine two has more words.\\nkey-value pairs follow\\nhere.\\tDone.\\u00a0Ok."}',
    '{"path": "C:\\\\new\\\\table\\\\ghp_notes\\\\nfile.txt"}',
    '{"o": "skip\\u2028the\\u200bnext\\u00a0words, sk-learn and hf_hub are libraries"}',
  ]) {
    assert.equal(redact(text), text);
  }
});

test('a long run of backslashes costs one look per position', () => {
  const text = 'AKIA' + body(10, UPPER) + '\\'.repeat(50000) + 'n' + body(10, UPPER);
  const start = process.hrtime.bigint();
  redact(text);
  assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 2000);
});
