'use strict';

// cmd.exe delayed expansion (!name!) of a variable the same command sets, checked through the guard.
// The Python guard expands it the same way (packages/zn-gate-py/tests/test_cmd_delayed_variables.py). A !name! with no
// earlier set is left alone, so "echo Hello!" stays allowed. Every name and value is fictional.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { checkToolCall } = require('../lib/guard');

function check(text) {
  return checkToolCall('shell', { command: text });
}

const BLOCKED = [
  'set X=.env & type !X!',
  'set X=.env&& type !x!',
  'set p=.e&& set q=nv&& type !p!!q!',
  'set X=.env && cmd /v:on /c type !X!',
  'set X=.env&& more < !X!',
  'set X=.env&& findstr . !X!',
  // The percent spelling keeps working next to the delayed one:
  'set X=.env & type %X%',
  'set p=.e&& set q=nv&& type %p%!q!',
];

const ALLOWED = [
  'echo Hello!',
  'echo "wow! really!"',
  'set p=x&& echo !p!',
  'echo !p!',
  'type !MISSING!',
  'set X=notes.md & type !X!',
  'set p=notes&& set q=.md&& type !p!!q!',
  'type README.md!',
];

for (const text of BLOCKED) {
  test(`delayed variable set earlier is expanded: ${text}`, () => {
    const res = check(text);
    assert.equal(res.verdict, 'block', text);
    assert.equal(res.rule, 'path:sensitive_file');
  });
}

for (const text of ALLOWED) {
  test(`delayed variable without a matching set is left alone: ${text}`, () => {
    const res = check(text);
    assert.equal(res.verdict, 'allow', `${text} (${res.rule})`);
  });
}

test('expansion is bounded and fails closed', () => {
  const text = `set X=${'A'.repeat(3000)}&& type ${'!X!'.repeat(40)}`;
  assert.equal(check(text).verdict, 'block');
});
