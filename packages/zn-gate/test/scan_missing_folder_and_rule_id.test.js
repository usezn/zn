'use strict';
// B-8983: a scan of a missing folder names the path and the next step, as the Python CLI does.
// B-8985: the blocked-command text has no internal rule id; denialOf() and the evidence log keep it.
// The throwaway folders live under the system temp folder, never the real ~/.zn.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const destructive = require('../lib/destructive');
const runner = require('../lib/hooks/runner');
const { getAdapter } = require('../lib/agents');
const { explainRule } = require('../lib/rule-explanations');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const DISK_CMD = 'Clear-Disk -Number 1';

test('scan of a missing folder gives the path and the next step', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'b8983-scan-'));
  try {
    const missing = path.join(sandbox, 'no-such-folder');
    const r = spawnSync(process.execPath, [CLI, 'scan', missing], {
      encoding: 'utf8',
      env: { ...process.env, HOME: sandbox, ZN_HOME: path.join(sandbox, 'zn') },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(
      r.stderr.includes(
        'Error: target path not found: ' + missing +
        '. Check the spelling and the folder you run zn-gate from, then try again.'
      ),
      r.stderr
    );
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('blocked-command text has no rule id; denialOf keeps it', () => {
  const msg = destructive.denial(DISK_CMD, ['disk_overwrite']);
  assert.ok(msg.startsWith('zn blocked this: it writes to or formats a disk device'), msg);
  assert.ok(!msg.includes('(rule:') && !msg.includes('destructive:'), msg);
  const d = destructive.denialOf(DISK_CMD, ['disk_overwrite']);
  assert.equal(d.rule, 'destructive:disk_overwrite');
  assert.equal(d.message, msg);
  assert.equal(destructive.denialOf(DISK_CMD, []), null);
});

test('a destructive hook block: the text has no rule id, the ledger and zn why keep it', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'b8983-hook-'));
  try {
    const input = { session_id: 's', cwd: sandbox, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: DISK_CMD }, tool_use_id: 't' };
    const res = await runner.handle(getAdapter('claude-code'), input, { home: sandbox });
    assert.equal(res.decision.decision, 'deny');
    assert.ok(!res.decision.message.includes('destructive:') && !res.decision.message.includes('(rule:'), res.decision.message);
    const file = path.join(sandbox, '.zn', 'evidence.jsonl');
    const records = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(records.length, 1);
    assert.equal(records[0].rule, 'destructive:disk_overwrite');
    assert.ok(explainRule('destructive:disk_overwrite'), 'zn why can explain the id');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
