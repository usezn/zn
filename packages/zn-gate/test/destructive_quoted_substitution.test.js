'use strict';

process.env.ZN_STATS = 'off';

// A command substitution inside double quotes ("$(...)") is read as a command of its own, and the same decision applies to the
// whole line; a variable set earlier on the line is filled in. One that cannot be read (not closed, nested more than three deep)
// is refused, and harmless substitutions stay allowed. The cases are shared with the Python package
// (fixtures/quoted_subst_cases.json). Only the text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { checkCommand, denial } = require('../lib/destructive');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'quoted_subst_cases.json'), 'utf8')).cases;
const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('shared quoted substitution cases: each command gets the expected rule', () => {
  assert.ok(CASES.length >= 40);
  for (const c of CASES) assert.equal(rule(c.cmd), c.rule, c.cmd);
});

test('a refusal for a substitution that cannot be read follows the enabled rules', () => {
  const text = 'echo "$(echo "$(echo hi)"';
  assert.ok(denial(text, ['rm_root_home']));
  assert.equal(denial(text, []), null);
});
