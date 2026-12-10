'use strict';

process.env.ZN_STATS = 'off';

// The double-quoted substitutions of one command line share one reading budget: 200 bodies and 256 KiB of body text, nested
// readings included. A line within the budget is read as usual; one past it is refused (fail closed), not guessed at. The same
// limits apply in the Python package (tests/test_destructive_quoted_substitution_budget.py). Only the text is checked.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand, denial } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };
const bodies = (n) => 'echo "$(date)"; '.repeat(n) + 'true';
const nested = (n) => 'echo "$(echo "$(date)")"; '.repeat(n) + 'true';
// Each body is read with the assignment before it: "A=<2040 x>; date" is 2048 characters, so 128 of them are exactly 256 KiB.
const wide = (n) => 'A=' + 'x'.repeat(2040) + '; ' + 'echo "$(date)" '.repeat(n);

test('200 quoted substitutions are read, the 201st refuses the line', () => {
  assert.equal(rule(bodies(200)), 'allow');
  assert.equal(rule(bodies(201)), 'too_many_commands');
});

test('nested substitutions count against the same budget', () => {
  assert.equal(rule(nested(100)), 'allow');
  assert.equal(rule(nested(101)), 'too_many_commands');
});

test('256 KiB of body text is read, one more body refuses the line', () => {
  assert.equal((2040 + 8) * 128, 256 * 1024);
  assert.equal(rule(wide(128)), 'allow');
  assert.equal(rule(wide(129)), 'too_many_commands');
});

test('the budget belongs to one command line', () => {
  for (let k = 0; k < 3; k++) assert.equal(rule(bodies(200)), 'allow');
  assert.equal(rule(bodies(201)), 'too_many_commands');
  assert.equal(rule(bodies(200)), 'allow');
});

test('a destructive body inside the budget is still found', () => {
  assert.equal(rule(bodies(199) + '; echo "$(rm -rf /)"'), 'rm_root_home');
});

test('the refusal past the budget follows the enabled rules', () => {
  assert.ok(denial(bodies(201), ['rm_root_home']));
  assert.equal(denial(bodies(201), []), null);
});
