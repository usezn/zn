'use strict';

process.env.ZN_STATS = 'off';

// A check that keeps computing is stopped at the deadline of the hook and answered with the block of its agent. A timer alone
// cannot do that: it fires only when the running code gives the turn back.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const { tempDir } = require('./helpers/tmp');
const { setTimeLimit, clearTimeLimit, timed, timedModule } = require('../lib/hooks/time-limit');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const command = 'echo hi';
const EVENTS = {
  'claude-code': { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } },
  codex: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'u', tool_input: { command } },
  zcode: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } },
  cursor: { hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command } },
  gemini: { hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command } },
  copilot: { toolName: 'bash', toolArgs: { command } },
  antigravity: { toolCall: { name: 'run_command', args: { CommandLine: command } } },
  opencode: { hook: 'tool.execute.before', tool: 'bash', args: { command } },
};

test('a loop and a slow regular expression are stopped at the limit, and the answer is given once', () => {
  for (const slow of [() => { for (;;) { /* computing */ } }, () => /^(a+)+$/.test('a'.repeat(60) + '!')]) {
    let late = 0;
    setTimeLimit(200, () => { late++; });
    const from = Date.now();
    try { assert.throws(() => timed(slow), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' }); } finally { clearTimeLimit(); }
    assert.equal(late, 1);
    assert.ok(Date.now() - from < 5000, 'stopped after ' + (Date.now() - from) + ' ms');
  }
});

test('results, errors and nested calls pass through unchanged, with and without a limit', () => {
  const boom = new RangeError('as it is');
  const mod = { N: 3, RE: /x/, add(a, b) { return a + b + this.N; }, fail() { throw boom; }, nested() { return timed(() => 7); } };
  const m = timedModule(mod);
  const check = () => {
    assert.equal(m.N, 3); assert.equal(m.RE, mod.RE); assert.equal(m.add(1, 2), 6); assert.equal(m.nested(), 7);
    assert.throws(() => m.fail(), (e) => e === boom);
  };
  check();
  setTimeLimit(5000, () => assert.fail('not late'));
  try { check(); mod.add = () => 'replaced'; assert.equal(m.add(), 'replaced'); } finally { clearTimeLimit(); }
  assert.equal(Object.getOwnPropertySymbols(globalThis).includes(Symbol.for('zn.hook.timed')), false);
});

test('the rules export no async function: the limit would not hold after its first await', () => {
  for (const [name, v] of Object.entries(require('../lib/hooks/policy'))) assert.ok(!/^Async/.test(Object.prototype.toString.call(v).slice(8)), name);
});

test('every agent gets its block when a check keeps computing past the deadline', (t) => {
  const home = tempDir(t, 'zn-late-');
  for (const [agent, event] of Object.entries(EVENTS)) {
    const from = Date.now();
    const r = spawnSync(process.execPath, [RUNNER, agent], {
      input: JSON.stringify(event), encoding: 'utf8', timeout: 25000, windowsHide: true,
      env: { ...process.env, HOME: home, USERPROFILE: home, ZN_STATS: 'off', ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_HOOK_FAULT: 'busy', ZN_TEST_HOOK_HANG_MS: '20000', ZN_TEST_HOOK_DEADLINE_MS: '1000' },
    });
    const ms = Date.now() - from;
    assert.ok(ms < 15000, agent + ': answered after ' + ms + ' ms');
    // Antigravity ignores a hook that exits non-zero: its refusal is the JSON with exit 0. The others block by exit 2.
    assert.equal(r.status, agent === 'antigravity' ? 0 : 2, agent + ': ' + JSON.stringify(r));
    if (agent === 'antigravity') assert.equal(JSON.parse(r.stdout).decision, 'deny');
    assert.match(r.stdout + r.stderr, /did not finish in time|could not finish in time/, agent);
  }
});
