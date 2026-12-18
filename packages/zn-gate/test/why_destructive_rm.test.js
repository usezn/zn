'use strict';

// `zn why` after a destructive-command block. The hook stores the rule id in the payload of its policy record
// (an id only, never the command), and `zn why` names it. Records from before this change carry no id and are
// still explained as the generic hook policy.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { logEvidence, verifyEvidenceLedger } = require('../lib/evidence');
const { explainRule, DESTRUCTIVE_REASONS } = require('../lib/rule-explanations');
const destructive = require('../lib/destructive');
const policy = require('../lib/hooks/policy');
const runner = require('../lib/hooks/runner');
const { getAdapter } = require('../lib/agents');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const created = [];
test.after(() => { for (const d of created) fs.rmSync(d, { recursive: true, force: true }); });

// Analysed only, never run: the command is text handed to the policy.
const DESTRUCTIVE = ['rm', '-rf', '~'].join(' ');

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-why-rm-'));
  created.push(home);
  const file = path.join(home, '.zn', 'evidence.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { home, file };
}
function why(home, args = []) {
  return spawnSync(process.execPath, [CLI, 'why', ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', ZN_HOME: '' },
  });
}

test('a destructive command is denied by the policy, and zn why names the rule', async () => {
  const denial = policy.bashDenial(DESTRUCTIVE, { cwd: '/home/example', home: '/home/example', destructiveRules: ['rm_root_home'] });
  assert.match(String(denial), /deletes the home folder/);

  const { home, file } = setup();
  const ev = { session_id: 's', cwd: home, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: DESTRUCTIVE }, tool_use_id: 't' };
  const res = await runner.handle(getAdapter('claude-code'), ev, { home });
  assert.equal(res.decision.decision, 'deny');

  const records = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(records.length, 1);
  assert.equal(records[0].rule, 'hook-pre_tool-policy', 'the rule field keeps its generic id');
  assert.equal(JSON.parse(records[0].payload_preview).check, 'destructive:rm_root_home');
  assert.ok(!JSON.stringify(records[0]).includes('-rf'), 'no command text is stored');
  assert.equal(verifyEvidenceLedger(file).valid, true);

  const r = why(home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /hook-pre_tool-policy - A destructive command \(destructive:rm_root_home\)/);
  assert.match(r.stdout, /deletes the home folder/);
  assert.match(r.stdout, /own terminal/);
  assert.doesNotMatch(r.stdout, /Missing from the log/);
});

test('a record from before the rule id was stored is still explained as the generic hook policy', () => {
  const { home, file } = setup();
  logEvidence({
    agent: 'claude-code', phase: 'hook-pre_tool', tool_name: 'Bash',
    payload: JSON.stringify({ event: 'pre_tool', tool: 'Bash', kinds: [] }),
    verdict: 'block', rule: 'hook-pre_tool-policy', reason: 'blocked by the zn hook policy', engine: 'zn-hook',
  }, file, { noStats: true, _plainPreview: true });
  const info = explainRule('hook-pre_tool-policy');
  assert.ok(info && info.name && info.allow.note);
  const r = why(home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('hook-pre_tool-policy - ' + info.name));
  assert.match(r.stdout, /Missing from the log: which check of the hook fired/);
});

test('an id that is not a destructive rule is never shown as one', () => {
  const rec = (check) => ({ payload_preview: JSON.stringify({ event: 'pre_tool', tool: 'Bash', kinds: [], check }) });
  for (const bad of ['destructive:nope', 'rm something', 'destructive:__proto__', 42, '']) {
    const info = explainRule('hook-pre_tool-policy', rec(bad));
    assert.ok(info.incomplete, String(bad));
    assert.doesNotMatch(info.name, /destructive command/i);
  }
  assert.match(explainRule('hook-pre_tool-policy', rec('destructive:pipe_to_shell')).name, /destructive:pipe_to_shell/);
});

test('every destructive rule id has a plain reason here', () => {
  for (const id of destructive.RULES) assert.ok(DESTRUCTIVE_REASONS[id], id);
  const extra = Object.keys(DESTRUCTIVE_REASONS).filter((id) => !destructive.RULES.includes(id));
  assert.deepEqual(extra.sort(), ['destructive:command_not_a_string', 'destructive:too_many_commands']);
});
