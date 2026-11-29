'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: each command is a string given to the evaluators. Nothing is run and no real path is read.
// Shared with packages/zn-gate-py/tests/test_zn_state_delete_parity.py: the zn state folder written with Unicode spaces,
// fullwidth characters or look-alike letters is refused, and cmd deletes with upper-case switches in the project are not.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const policy = require('../lib/hooks/policy');
const destructive = require('../lib/destructive');
const guard = require('../lib/guard');
const fx = require('./fixtures/zn_state_delete_parity.json');

const HOME = path.join(path.sep, 'home', 'sample');
const O = { cwd: path.join(HOME, 'proj'), home: HOME, env: {}, powershell: true, destructiveRules: destructive.RULES.map((r) => r.replace(/^destructive:/, '')) };

function refused(cmd) {
  if (policy.bashDenial(cmd, O)) return true;
  if (destructive.checkCommand(cmd).verdict === 'block') return true;
  return guard.checkToolCall('PowerShell', { command: cmd }).verdict === 'block';
}

test('the zn state folder in a Unicode spelling is refused', () => {
  for (const cmd of fx.block) assert.ok(refused(cmd), JSON.stringify(cmd));
});

test('a project-relative delete or read is allowed', () => {
  for (const cmd of fx.allow) assert.ok(!refused(cmd), JSON.stringify(cmd));
});
