'use strict';

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkCommand } = require('../lib/destructive');
const { bashDenial } = require('../lib/hooks/policy');

const root = path.resolve(__dirname, '../../..');
const PY = path.join(root, 'packages/zn-gate-py/src/zn_gate/destructive.py');
const RS = path.join(root, 'src/engine/rules.rs');
const reasonOf = (cmd) => checkCommand(cmd).reason.replace('Destructive command: ', '');

test('the message says what was found, why it is refused and what to run instead', () => {
  for (const cmd of ['powershell -EncodedCommand ZQA=', 'pwsh -enc !!!!']) {
    const reason = reasonOf(cmd);
    assert.match(reason, /PowerShell encoded command that could not be decoded/);
    assert.match(reason, /so it cannot be checked/);
    assert.match(reason, /in plain text with -Command instead/);
    assert.ok(bashDenial(cmd, { home: '/home/example', cwd: '/home/example/app', env: {} }).includes(reason));
  }
});

test('what the message suggests is accepted for a harmless command', () => {
  assert.equal(checkCommand('powershell -Command "Get-ChildItem"').verdict, 'allow');
});

test('Node.js, Python and the gateway use the same words', { skip: !(fs.existsSync(PY) && fs.existsSync(RS)) && 'not in the repository' }, () => {
  const reason = reasonOf('pwsh -enc !!!!');
  const py = /"encoded_command_undecodable": "([^"]*)"/.exec(fs.readFileSync(PY, 'utf8'));
  const rs = /const UNDECODABLE_REASON: &str = "([^"]*)";/.exec(fs.readFileSync(RS, 'utf8'));
  assert.equal(py && py[1], reason);
  assert.equal(rs && rs[1], reason);
});
