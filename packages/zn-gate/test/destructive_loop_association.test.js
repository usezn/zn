'use strict';

process.env.ZN_STATS = 'off';

// losetup that associates a block device is a disk overwrite, like dd of=/dev/sda (same device set, same path
// normalisation). A loop device with a file behind it, detach and listing stay allowed, and a write to /dev/loopN keeps its
// existing reading. The cases are shared with the Python package (fixtures/loop_association_cases.json).
// Only the text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { checkCommand } = require('../lib/destructive');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'loop_association_cases.json'), 'utf8')).cases;
const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('shared loop association cases: each command gets the expected rule', () => {
  assert.ok(CASES.length >= 25);
  for (const c of CASES) assert.equal(rule(c.cmd), c.rule, c.cmd);
});
