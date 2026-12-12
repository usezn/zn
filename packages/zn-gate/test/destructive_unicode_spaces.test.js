'use strict';

// Node twin of tests/test_destructive_unicode_spaces.py: both read the same table and must decide the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCommand, denial, RULES } = require('../lib/destructive');
const table = require('./fixtures/destructive_unicode_spaces.json');

const spaces = table.spaces.map((h) => String.fromCodePoint(parseInt(h, 16)));

test('destructive: a Unicode space around an operator or argument does not hide a blocked command', () => {
  for (const space of spaces) {
    for (const { cmd, rule } of table.blocked) {
      const text = cmd.split('{S}').join(space);
      assert.equal(checkCommand(text).rule, rule, 'U+' + space.codePointAt(0).toString(16) + ' in ' + cmd);
    }
  }
});

test('destructive: a Unicode space in an ordinary command does not make it blocked', () => {
  for (const space of spaces) {
    for (const cmd of table.allowed) {
      const text = cmd.split('{S}').join(space);
      assert.equal(checkCommand(text).verdict, 'allow', 'U+' + space.codePointAt(0).toString(16) + ' in ' + cmd);
    }
  }
});

test('destructive: the agent hooks (denial) read the same Unicode spaces as checkCommand', () => {
  const all = RULES.map((r) => r.replace(/^destructive:/, ''));
  for (const space of spaces) {
    for (const { cmd, rule } of table.blocked) {
      const text = cmd.split('{S}').join(space);
      const d = denial(text, all);
      assert.ok(d && d.includes('(rule: ' + rule + ')'), 'U+' + space.codePointAt(0).toString(16) + ' in ' + cmd);
    }
    for (const cmd of table.allowed) {
      const text = cmd.split('{S}').join(space);
      assert.equal(denial(text, all), null, 'U+' + space.codePointAt(0).toString(16) + ' in ' + cmd);
    }
  }
});
