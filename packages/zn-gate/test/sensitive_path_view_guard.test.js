'use strict';

// The path view is only built for texts that hold a word of a protected name once quotes and backslashes are taken out
// (mayHoldSensitivePath in lib/rules.js). These spellings reach a protected name only through the view, so they must stay
// blocked, and a large text without such a word must stay allowed.

const test = require('node:test');
const assert = require('node:assert');
const { checkToolCall } = require('../lib/guard');

const BS = String.fromCharCode(92);

test('spellings that only the path view resolves are still blocked', () => {
  const commands = [
    'cat .e"n"v',
    "cat .e'n'v",
    'cat .e' + BS + 'nv',
    'cat ~/.ss"h"/id_rsa',
    'cat $HOME/.aws/crede"ntials',
    'cat /etc/./shadow',
    'cat /etc/x/../passwd',
    'cat ${PWD}env',
    'sort -o.env',
  ];
  for (const command of commands) {
    const res = checkToolCall('shell', { command });
    assert.strictEqual(res.rule, 'path:sensitive_file', command + ': ' + res.verdict + ' (' + res.rule + ')');
  }
});

test('a large text without a protected name does not trip the path rule', () => {
  const text = 'function handler(req, res) {\n  return res.json({ ok: true });\n}\n'.repeat(1500);
  const res = checkToolCall('shell', { command: 'echo ' + JSON.stringify(text.slice(0, 20000)) });
  assert.notStrictEqual(res.rule, 'path:sensitive_file');
});
