'use strict';

// lib/broker/secrets-tools.js: the list of zn's own secrets tools and the exact-name check. test/secrets_tool_names.test.js
// already covers the list against the server and the plain near-misses; this file covers the rest: the list cannot be
// changed at run time, and a name with a server prefix, padding or a different case is never taken for one of ours.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SECRETS_TOOL_NAMES, isSecretsToolName } = require('../lib/broker/secrets-tools');

test('the list is frozen: a caller cannot add or change a tool name at run time', () => {
  assert.equal(Object.isFrozen(SECRETS_TOOL_NAMES), true);
  assert.throws(() => { SECRETS_TOOL_NAMES.push('secrets_fake_tool'); }, TypeError);
  assert.throws(() => { SECRETS_TOOL_NAMES[0] = 'secrets_fake_tool'; }, TypeError);
  assert.equal(isSecretsToolName('secrets_fake_tool'), false);
});

test('a server prefix, padding, a newline or another case never makes a name one of zn tools', () => {
  for (const name of SECRETS_TOOL_NAMES) {
    const variants = [
      'mcp__secrets__' + name,
      'mcp__secrets___' + name,
      ' ' + name,
      name + ' ',
      name + '\n',
      name.toUpperCase(),
      name.replace('_', '-'),
      name + '_',
    ];
    for (const bad of variants) {
      assert.equal(isSecretsToolName(bad), false, JSON.stringify(bad));
    }
  }
});

test('non-string values and arrays of a tool name are never a tool', () => {
  for (const value of [['secrets_list'], { name: 'secrets_list' }, new String('secrets_list'), true, 0, Symbol('secrets_list')]) {
    assert.equal(isSecretsToolName(value), false, String(typeof value));
  }
});
