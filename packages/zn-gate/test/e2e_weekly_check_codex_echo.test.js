'use strict';

process.env.ZN_STATS = 'off';

// The weekly agent compatibility check compares what the model saw at each step with the committed evidence.
// Codex up to 0.176 ended a hook block with " Command: <command>" and 0.177 and later do not; the check must
// treat the two the same, because that echo is Codex's wording and not something zn controls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const CHECK = path.join(__dirname, '..', '..', '..', 'bench', 'e2e', 'harness', 'weekly_check.js');
const BLOCK = 'Command blocked by PreToolUse hook: zn: a secret marker in the arguments of a command is not filled in.';
const CMD = 'node -e "console.log(process.argv[1])" __ZN_DB_PASSWORD__';

function summary(echo) {
  return 'requests to the provider: 1\n\nstep 1: exec_command ' + JSON.stringify({ cmd: CMD }) + '\n  result: ' + BLOCK + (echo ? ' Command: ' + CMD : '') + '\n';
}

function evidence(dir, text) {
  const d = path.join(dir, 'codex');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'summary.txt'), text);
  fs.writeFileSync(path.join(d, 'leak-check.txt'), 'sent: 1 file(s), 0 finding(s)\nlocal: 1 file(s), 0 finding(s)\n');
  fs.writeFileSync(path.join(d, 'run.txt'), 'agent version: codex-cli test\n');
  fs.writeFileSync(path.join(d, 'exit-codes.txt'), 'task exit=0\n');
  fs.writeFileSync(path.join(d, 'confirmations.jsonl'), '');
}

function check(t, base, fresh) {
  const root = tempDir(t, 'zn-weekly-');
  evidence(path.join(root, 'base'), base);
  evidence(path.join(root, 'new'), fresh);
  const r = spawnSync(process.execPath, [CHECK, path.join(root, 'base'), path.join(root, 'new'), path.join(root, 'r.json'), path.join(root, 'r.md'), 'codex'], { encoding: 'utf8' });
  return r;
}

test('a Codex block with and without the echoed command is the same step', (t) => {
  assert.equal(check(t, summary(true), summary(false)).status, 0);
  assert.equal(check(t, summary(false), summary(true)).status, 0);
});

test('a marker in the zn reason itself still counts', (t) => {
  const other = summary(false).replace('is not filled in.', 'is not filled in __ZN_DB_PASSWORD__.');
  assert.equal(check(t, summary(false), other).status, 1);
});

test('a marker after "Command:" counts when it is not the command of the step', (t) => {
  for (const text of [
    BLOCK + ' Command: other __ZN_GITHUB_TOKEN__',
    BLOCK + ' Command: ' + CMD + ' __ZN_GITHUB_TOKEN__',
    BLOCK + ' Command: __ZN_GITHUB_TOKEN__ Command: ' + CMD,
    BLOCK + ' Command: ' + CMD + ' Command: ' + CMD,
  ]) {
    const fresh = summary(false).replace(BLOCK, () => text);
    assert.notEqual(fresh, summary(false));
    assert.equal(check(t, summary(false), fresh).status, 1, text);
  }
});

test('the echo of a step whose arguments cannot be read is not removed', (t) => {
  const fresh = summary(true).replace(JSON.stringify({ cmd: CMD }), () => '{"cmd":"node');
  assert.equal(check(t, summary(false), fresh).status, 1);
});
