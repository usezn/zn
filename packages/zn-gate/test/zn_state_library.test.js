'use strict';

// The library refuses the zn vault folder (~/.zn) as the agent hooks and the Python package do (path:zn_state).
// Static strings only; nothing is run. Python twin: tests/test_zn_state_library.py.

const test = require('node:test');
const assert = require('node:assert');
const { checkToolCall } = require('../lib/guard');
const { evaluate } = require('../lib/rules');

const HOME = '/home/user';
const opts = { home: HOME, env: {}, cwd: HOME + '/project' };

const BLOCKED = [
  ['write_file', { path: HOME + '/.zn/policy.json', content: '{"hooks":{}}' }],
  ['shell', { command: 'echo "{}" > ' + HOME + '/.zn/policy.json' }],
  ['shell', { command: 'rm ' + HOME + '/.zn/policy.json' }],
  ['write_file', { path: HOME + '/.zn/config.json', content: '{"hooks":{}}' }],
  ['shell', { command: 'echo "{}" > ' + HOME + '/.zn/config.json' }],
  ['shell', { command: 'rm ' + HOME + '/.zn/config.json' }],
  ['shell', { command: 'mv ' + HOME + '/.zn ' + HOME + '/.zn.off' }],
  ['shell', { command: 'chmod 000 ' + HOME + '/.zn' }],
];

const ALLOWED = [
  ['write_file', { path: HOME + '/project/.zn/notes.txt', content: 'example' }],
  ['shell', { command: 'echo example > ' + HOME + '/project/znotes.txt' }],
  ['shell', { command: 'ls ' + HOME + '/project' }],
  ['write_file', { path: HOME + '/.znote/a.txt', content: 'example' }],
];

test('the eight vault-folder actions are blocked with path:zn_state', () => {
  for (const [tool, args] of BLOCKED) {
    const strings = Object.values(args);
    const hit = strings.map((t) => evaluate(t, opts)).find((r) => r.verdict === 'block');
    assert.ok(hit, JSON.stringify(args));
    assert.strictEqual(hit.rule, 'path:zn_state', JSON.stringify(args));
  }
});

test('harmless look-alikes are allowed', () => {
  for (const [tool, args] of ALLOWED) {
    for (const t of Object.values(args)) {
      assert.notStrictEqual(evaluate(t, opts).rule, 'path:zn_state', t);
    }
  }
});

test('checkToolCall refuses the folder under the real home folder', () => {
  const home = process.env.HOME;
  assert.ok(home && home.startsWith('/'), 'hermetic HOME expected');
  const res = checkToolCall('write_file', { path: home + '/.zn/policy.json', content: 'x' });
  assert.strictEqual(res.verdict, 'block');
  assert.strictEqual(res.rule, 'path:zn_state');
  const ok = checkToolCall('write_file', { path: home + '/project/.zn/x.txt', content: 'x' });
  assert.strictEqual(ok.verdict, 'allow');
});
