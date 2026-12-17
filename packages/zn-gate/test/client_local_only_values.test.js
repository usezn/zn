'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { localOnlyEnv, _warned } = require('../lib/env-flag');
const client = require('../lib/client');

function withEnv(value, fn) {
  const saved = { l: process.env.ZN_LOCAL_ONLY, c: process.env.ZN_CLOUD, k: process.env.ZN_API_KEY };
  if (value === undefined) delete process.env.ZN_LOCAL_ONLY; else process.env.ZN_LOCAL_ONLY = value;
  process.env.ZN_CLOUD = '1';
  process.env.ZN_API_KEY = 'zn_test_' + 'notarealkey_0000';
  try { return fn(); } finally {
    for (const [k, v] of [['ZN_LOCAL_ONLY', saved.l], ['ZN_CLOUD', saved.c], ['ZN_API_KEY', saved.k]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

test('ZN_LOCAL_ONLY: 1, true, yes, on in any case keep everything local', () => {
  for (const v of ['1', 'true', 'TRUE', 'yes', 'On', ' yes ']) {
    withEnv(v, () => {
      assert.equal(localOnlyEnv(), true, v);
      assert.equal(client.isCloudEnabled(), false, v);
    });
  }
});

test('ZN_LOCAL_ONLY: unset, empty, 0, false, no, off leave the cloud opt-in alone', () => {
  for (const v of [undefined, '', '0', 'false', 'No', 'off']) {
    withEnv(v, () => assert.equal(localOnlyEnv(), false, String(v)));
  }
});

test('ZN_LOCAL_ONLY: an unrecognised value is said once on stderr and treated as on', (t) => {
  const writes = [];
  t.mock.method(process.stderr, 'write', (s) => { writes.push(String(s)); return true; });
  _warned.clear();
  withEnv('maybe', () => {
    assert.equal(localOnlyEnv(), true);
    assert.equal(localOnlyEnv(), true);
  });
  assert.equal(writes.length, 1);
  assert.match(writes[0], /ZN_LOCAL_ONLY/);
});

test('ZN_LOCAL_ONLY: the warning never echoes the raw value', (t) => {
  const writes = [];
  t.mock.method(process.stderr, 'write', (s) => { writes.push(String(s)); return true; });
  _warned.clear();
  const secret = 'sk-test-' + 'example-0000\n\u001b[31m';
  withEnv(secret, () => assert.equal(localOnlyEnv(), true));
  assert.equal(writes.length, 1);
  assert.ok(!writes[0].includes('sk-test'));
  assert.ok(!writes[0].includes('example-0000'));
  assert.ok(!writes[0].includes('\u001b'));
  assert.match(writes[0], /ZN_LOCAL_ONLY/);
});
