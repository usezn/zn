'use strict';

process.env.ZN_STATS = 'off';

// A variable set earlier on the line is filled in inside backtick and double-quoted $( ) bodies, and an assignment in front of a
// command (X=~ sh -c '...', also through env, sudo, time, nohup, eval) is part of what the child shell string reads. A
// double-quoted string is filled in by the parent first, so a prefix assignment is not what it reads. The cases are shared with
// the Python package (fixtures/scope_cases.json). Only the text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { checkCommand } = require('../lib/destructive');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'scope_cases.json'), 'utf8')).cases;
const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('shared scope cases: each command gets the expected rule', () => {
  assert.ok(CASES.length >= 40);
  for (const c of CASES) assert.equal(rule(c.cmd), c.rule, c.cmd);
});
