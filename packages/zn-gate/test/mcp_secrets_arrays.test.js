'use strict';
// Masking of values in arrays under a secret-named key, and of secret names in
// the plural. Every value is invented and assembled at run time. The same cases
// are in packages/zn-gate-py/tests/test_mcp_secrets_arrays.py.

const test = require('node:test');
const assert = require('node:assert/strict');
const mcp = require('../lib/mcp-secrets');

const MASK = '[REDACTED_MCP]';
const v = (n) => 'ZNTESTFAKE' + 'q8v3Lm9x2W' + n;

function mask(text, file) {
  return mcp.maskMcpValues(text, mcp.findMcpConfigSecretSpans(text, file === undefined ? {} : { file }));
}

function assertMasked(text, values) {
  const out = mask(text);
  for (const x of values) assert.ok(!out.includes(x), 'still present: ' + x + ' in ' + out);
  assert.ok(out.includes(MASK));
  return out;
}

test('every string of an array on one line is masked', () => {
  const out = assertMasked('{"API_TOKEN": ["' + v(1) + '", "' + v(2) + '", "' + v(3) + '"]}', [v(1), v(2), v(3)]);
  assert.equal(out, '{"API_TOKEN": ["' + MASK + '", "' + MASK + '", "' + MASK + '"]}');
});

test('arrays inside arrays under a secret key are masked, on one line and on several', () => {
  assertMasked('{"API_TOKEN": [["' + v(1) + '"], ["' + v(2) + '", ["' + v(3) + '"]]]}', [v(1), v(2), v(3)]);
  assertMasked(['{"API_TOKEN": [', '  ["' + v(1) + '"],', '  [', '    "' + v(2) + '"', '  ]', ']}'].join('\n'), [v(1), v(2)]);
});

test('objects inside an array under a secret key are masked under value-like keys', () => {
  assertMasked('{"API_TOKEN": [{"label": "one", "value": "' + v(1) + '"}, {"value": "' + v(2) + '"}]}', [v(1), v(2)]);
  assertMasked(['{"API_TOKEN": [', '  {"name": "one", "value": "' + v(1) + '"},', '  {"name": "two", "default": "' + v(2) + '"}', ']}'].join('\n'), [v(1), v(2)]);
});

test('an array of arrays of objects is masked', () => {
  assertMasked('{"API_TOKEN": [[{"value": "' + v(1) + '"}]]}', [v(1)]);
});

test('plural secret names are secret names', () => {
  for (const name of ['TOKENS', 'API_KEYS', 'apiKeys', 'client_secrets', 'PASSWORDS', 'secrets', 'access_tokens', 'credentials']) {
    assert.equal(mcp.findMcpConfigSecrets('{"' + name + '": "' + v(1) + '"}').length, 1, name);
    assertMasked('{"' + name + '": ["' + v(1) + '", "' + v(2) + '"]}', [v(1), v(2)]);
    assertMasked('{"' + name + '": [["' + v(1) + '"]]}', [v(1)]);
  }
});

test('plural names in TOML are masked', () => {
  assertMasked('TOKENS = ["' + v(1) + '", "' + v(2) + '"]', [v(1), v(2)]);
  assertMasked('api_keys = [\n  "' + v(1) + '",\n  "' + v(2) + '",\n]', [v(1), v(2)]);
});

test('the array ends where the brackets end', () => {
  const out = mask('{"TOKENS": ["' + v(1) + '"], "names": ["' + v(2) + '"], "other": "' + v(3) + '"}');
  assert.ok(!out.includes(v(1)));
  assert.ok(out.includes(v(2)));
  assert.ok(out.includes(v(3)));
});

test('names that are not credentials stay as they were', () => {
  const names = ['tokenizer', 'keys_count', 'max_tokens', 'total_tokens', 'prompt_tokens', 'ssh_keys', 'public_keys', 'sort_keys', 'primary_keys', 'keys', 'hotkeys_enabled'];
  for (const name of names) {
    for (const text of ['{"' + name + '": "' + v(1) + '"}', '{"' + name + '": ["' + v(1) + '", ["' + v(2) + '"]]}']) {
      assert.equal(mask(text), text, text);
      assert.deepEqual(mcp.findMcpConfigSecrets(text), [], text);
    }
  }
});

test('the report of a plural name and of an array keeps its shape: one finding per line, name and kind', () => {
  const text = '{"API_KEYS": ["' + v(1) + '", "' + v(2) + '"]}';
  assert.deepEqual(mcp.findMcpConfigSecrets(text), [{ line: 1, kind: 'environment variable', name: 'API_KEYS' }]);
});
