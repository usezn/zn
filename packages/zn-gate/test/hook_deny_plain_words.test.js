'use strict';
// What a hook refusal says in plain words: no rule ids, no parser terms, no raw ZN_ codes, and a next step.
// The rule id and the raw error stay available with ZN_VERBOSE=1 (the verbose text is pinned in block_message_parts.test.js).

process.env.ZN_STATS = 'off';
delete process.env.ZN_VERBOSE;
delete process.env.DEBUG;

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const policy = require('../lib/hooks/policy');
const runner = require('../lib/hooks/runner');
const destructive = require('../lib/destructive');
const messages = require('../lib/messages');
const { tempDir } = require('./helpers/tmp');

// Words a vibecoder does not know, and the ids and codes that belong in a bug report.
const JARGON = /\(rule: |secret-file:|size:command-too-long|vault:unavailable|egress-check|destructive:[a-z_]+|command substitution|dynamic loader|pipeline|\bmarkers?\b|\bstdin\b|unknown event|\bZN_[A-Z_]+\b(?!>)/;
// __ZN_NAME__ placeholders are the user-facing stand-in for a secret, so they are allowed.
const clean = (msg) => String(msg).replace(/__ZN_[A-Za-z_<>]+__/g, '');

function plain(msg, label) {
  assert.equal(typeof msg, 'string', label);
  assert.doesNotMatch(clean(msg), JARGON, label + ': ' + msg);
  assert.match(msg, /Next step|Ask the user|ask the user|Tell the user|tell the user|Run |Open |Write the file name|Reinstall|reinstall|Check |Give the commands|Try again|Name the files/, label + ' says what to do next: ' + msg);
}

test('file read refusals use plain words and keep the rule id for verbose output', (t) => {
  const dir = tempDir(t, 'zn-plain-words-');
  fs.mkdirSync(path.join(dir, 'deploy'));
  fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=not-a-real-key-123\n');
  fs.writeFileSync(path.join(dir, 'deploy', 'server.key'), '-----BEGIN PRIVATE KEY-----\nZN-TEST-FAKE\n-----END PRIVATE KEY-----\n');
  const o = { cwd: dir, home: dir, env: {} };
  plain(policy.readDenial(path.join(dir, '.env'), o), '.env read');
  plain(policy.readDenial(path.join(dir, 'deploy', 'server.key'), o), 'key read');
  plain(policy.bashDenial('dotenvx get KEY -f .env', o), 'dotenvx get');
  plain(policy.bashDenial('echo ' + 'a'.repeat(policy.SHELL_SCAN_CAP)), 'too long');
  process.env.ZN_VERBOSE = '1';
  try {
    assert.match(policy.readDenial(path.join(dir, '.env'), o), /\(rule: secret-file:dotenv\)/);
    assert.match(policy.bashDenial('echo ' + 'a'.repeat(policy.SHELL_SCAN_CAP)), /\(rule: size:command-too-long\)/);
  } finally { delete process.env.ZN_VERBOSE; }
});

test('a destructive command refusal has no rule id and still asks for confirmation', () => {
  const msg = destructive.denial('rm -rf ~', ['rm_root_home']);
  plain(msg, 'destructive');
  assert.match(msg, /Ask the user to confirm before running this command\./);
});

test('secret placeholder refusals say placeholder, and PowerShell says too complex', () => {
  plain(policy.wrapWithZnRun('psql __ZN_DB_PASSWORD__').reason, 'bash placeholder');
  plain(policy.wrapWithZnRun('echo __ZN_DB_PASSWORD__ $(date)').reason, 'substitution');
  plain(policy.wrapPowerShell('Get-Content a.txt | Out-File __ZN_GH__', { nodePath: 'C:/n/node.exe', runJs: 'C:/z/run.js', agent: 'claude-code' }).reason, 'PowerShell');
  assert.match(policy.wrapPowerShell('Get-Content a.txt | Out-File __ZN_GH__', { nodePath: 'C:/n/node.exe', runJs: 'C:/z/run.js', agent: 'claude-code' }).reason, /too complex/);
});

test('a library-loading variable in a .env is refused without loader jargon', (t) => {
  const dir = tempDir(t, 'zn-plain-words-ld-');
  const o = { cwd: dir, home: dir, env: {} };
  const msg = policy.bashDenial('echo LD_PRELOAD=/tmp/x.so >> .env', o);
  assert.ok(msg);
  plain(msg, 'LD_PRELOAD');
  assert.match(msg, /Ask the user to make it\./);
});

test('hook failures hide the raw code and the engine error unless ZN_VERBOSE=1', () => {
  const err = Object.assign(new Error('engine exploded'), { code: 'ZN_BOOM' });
  const r = runner.failDecision({ event: 'pre_tool' }, err, 'closed', 'claude-code');
  assert.doesNotMatch(r.message, /ZN_BOOM|engine exploded/);
  const vault = Object.assign(new Error('socket closed'), { code: 'ZN_LOCKED', vaultFailed: true });
  plain(runner.failDecision({ event: 'pre_tool' }, vault, 'closed', 'claude-code').message, 'vault down');
  const stop = runner.failDecision({ event: 'stop' }, err, 'closed', 'claude-code');
  assert.doesNotMatch(stop.notice, /ZN_BOOM/);
  const post = runner.failDecision({ event: 'post_tool', output: 'x' }, Object.assign(new Error('x'), { code: 'ZN_MALFORMED_TEXT' }), 'closed', 'claude-code');
  assert.doesNotMatch(JSON.stringify(post), /ZN_MALFORMED_TEXT/);
  process.env.ZN_VERBOSE = '1';
  try {
    assert.match(runner.failDecision({ event: 'pre_tool' }, err, 'closed', 'claude-code').message, /ZN_BOOM: engine exploded/);
  } finally { delete process.env.ZN_VERBOSE; }
});

test('the nesting texts say layers, not nesting', () => {
  for (const m of [messages.UNREADABLE_FILE_ADDRESS, messages.UNREADABLE_MCP_ARGUMENTS, messages.TOO_DEEP_ACTION]) {
    assert.doesNotMatch(m, /nested/);
    assert.match(m, /layers inside layers/);
    assert.match(m, /Next step/);
  }
});
