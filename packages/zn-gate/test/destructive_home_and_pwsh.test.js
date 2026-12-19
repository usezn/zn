'use strict';

process.env.ZN_STATS = 'off';

// A folder named by $PWD, ${PWD}, ~+ (the folder the line has reached), $OLDPWD, ~- (the previous folder, not tracked) and
// ~user / ~root (that user's home) is read like the same folder written another way. A download piped to pwsh or pwsh-preview is
// a download piped to a shell, and pwsh-preview is read as PowerShell. The cases are shared with the Python package
// (fixtures/home_pwsh_cases.json). Only the text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { checkCommand } = require('../lib/destructive');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'home_pwsh_cases.json'), 'utf8')).cases;
const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('shared home and pwsh cases: each command gets the expected rule', () => {
  assert.ok(CASES.length >= 60);
  for (const c of CASES) assert.equal(rule(c.cmd), c.rule, c.cmd);
});
