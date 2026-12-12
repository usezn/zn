'use strict';

// The secret list of `zn run --secrets` (split by splitList) and the refusal of a secret marker in
// the command arguments (assertNoArgvMarkers), both in lib/broker/run.js. Both helpers are internal,
// so they are reached through parseRunArgs and prepare. Fictitious names and values only.

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseRunArgs, prepare } = require('../lib/broker/run');

const secretsOf = (list) => parseRunArgs(['--secrets', list, '--', 'tool']).secrets;

// A vault that fails the test if it is asked anything: the argument check runs before it.
const untouchedVault = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : () => { throw new Error('vault used: ' + String(key)); }) });
const opts = { vault: untouchedVault, env: { PATH: '/usr/bin' }, cwd: '/tmp/zn-example', project: '/tmp/zn-example' };

test('secret list: only separators and blanks give no names', () => {
  assert.deepEqual(secretsOf(','), []);
  assert.deepEqual(secretsOf(',,,'), []);
  assert.deepEqual(secretsOf(' , \t ,  '), []);
  assert.deepEqual(parseRunArgs(['--secrets=,,', '--', 'tool']).secrets, []);
});

test('secret list: empty items between names are dropped and names keep their order', () => {
  assert.deepEqual(secretsOf('B_TWO,,,A_ONE'), ['B_TWO', 'A_ONE']);
  assert.deepEqual(secretsOf('  A_ONE  ,\t,B_TWO  '), ['A_ONE', 'B_TWO']);
  assert.deepEqual(parseRunArgs(['--secrets=,A_ONE,', '-s', ',,B_TWO', '--', 'tool']).secrets, ['A_ONE', 'B_TWO']);
});

test('secret list: quotes are not removed, so a quoted item is refused as a name', () => {
  for (const list of ['"A_ONE"', "'A_ONE'", 'A_ONE,"B_TWO"', '"A_ONE,B_TWO"']) {
    assert.throws(() => secretsOf(list), (e) => e.code === 'ZN_USAGE' && /invalid secret name/.test(e.message), list);
  }
  // The item is reported with its quotes, as written.
  assert.throws(() => secretsOf('A_ONE, "B_TWO" '), /invalid secret name "\\"B_TWO\\""/);
});

test('argument check: an argument holding a marker is refused before the vault is asked', async () => {
  for (const arg of ['__ZN_EXAMPLE_TOKEN__', '--token=__ZN_EXAMPLE_TOKEN__', 'https://user:__ZN_EXAMPLE_TOKEN__@example.com/', '"__ZN_EXAMPLE_TOKEN__"']) {
    await assert.rejects(
      prepare(parseRunArgs(['--', 'tool', 'one', arg]), opts),
      (e) => e.code === 'ZN_POLICY_DENIED' && e.message.includes('(__ZN_EXAMPLE_TOKEN__) is not filled in'),
      arg,
    );
  }
});

test('argument check: arguments without a named marker pass and are kept as written', async () => {
  const command = ['tool', 'plain', '', '__ZN_', 'ZN_EXAMPLE_TOKEN', '__zn_example_token__', '--url=https://example.com/a_b'];
  const out = await prepare(parseRunArgs(['--', ...command]), opts);
  assert.deepEqual(out.argv, command);
  assert.deepEqual(out.secrets, []);
});
