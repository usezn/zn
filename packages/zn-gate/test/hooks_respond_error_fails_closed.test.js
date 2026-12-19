'use strict';
process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const { handle } = require('../lib/hooks/runner');
const { getAdapter } = require('../lib/agents');

// Wraps the real adapter so that respond() throws on its first call only.
function throwingOnce(real, times = 1) {
  let n = 0;
  return Object.assign(Object.create(real), {
    id: real.id,
    normalize: (r) => real.normalize(r),
    respond(d) { if (n++ < times) throw new Error('write failed: SECRET-CONTENT'); return real.respond(d); },
  });
}
const engine = { check: () => ({ ok: true }) };
const pre = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo hi' } };
const post = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_response: { stdout: 'hello output' } };
const stop = { hook_event_name: 'Stop', last_assistant_message: 'done', stop_hook_active: false };

test('normal runs are unchanged', async () => {
  const a = getAdapter('claude-code');
  const r = await handle(a, post, { home: require('node:os').tmpdir() });
  assert.equal(r.decision.failClosed, undefined);
});

test('pre_tool: an error writing the answer blocks the call', async () => {
  const a = throwingOnce(getAdapter('claude-code'));
  const r = await handle(a, pre, { home: require('node:os').tmpdir() });
  assert.equal(r.decision.failClosed, true);
  assert.equal(r.output.hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(!JSON.stringify(r.output).includes('SECRET-CONTENT'));
});

test('post_tool: an error writing the answer withholds the output', async () => {
  const a = throwingOnce(getAdapter('claude-code'));
  const r = await handle(a, post, { home: require('node:os').tmpdir() });
  const out = r.output.hookSpecificOutput;
  assert.equal(out.hookEventName, 'PostToolUse');
  assert.ok(!JSON.stringify(out.updatedToolOutput).includes('hello output'));
  assert.match(JSON.stringify(out.updatedToolOutput), /hidden/);
});

test('stop: an error writing the answer gives the documented ask, never a block', async () => {
  const a = throwingOnce(getAdapter('codex'));
  const r = await handle(a, stop, { home: require('node:os').tmpdir() });
  assert.equal(r.decision.decision, 'ask');
  assert.equal(r.decision.failOpen, true);
});

test('when the adapter cannot answer at all the error is flagged for the last resort', async () => {
  const a = throwingOnce(getAdapter('claude-code'), 2);
  await assert.rejects(handle(a, post, { home: require('node:os').tmpdir() }), (e) => e.znRespondFailed === true);
});

// ---- Persistent respond failures: the withheld answer is written without calling the adapter. ----
const { withheldAnswer, oversizeEventForTest, POST_WITHHELD, POST_CAP_NOTE } = require('../lib/hooks/runner');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const AGENT_POST = ['claude-code', 'codex', 'copilot', 'opencode', 'zcode', 'cursor'];

test('withheldAnswer equals what each adapter returns for the withheld notice', () => {
  for (const id of AGENT_POST) {
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (c) => { chunks.push(String(c)); return true; };
    try {
      const keys = {
        'claude-code': { hook_event_name: 'PostToolUse', tool_response: 'x' },
        codex: { hook_event_name: 'PostToolUse', tool_response: 'x' },
        copilot: { hook_event_name: 'postToolUse', toolResult: 'x' },
        opencode: { hook: 'tool.execute.after' },
        zcode: { hook_event_name: 'PostToolUse', tool_response: 'x' },
        cursor: { hook_event_name: 'postToolUse', tool_output: 'x' },
      }[id];
      oversizeEventForTest(id, getAdapter(id), JSON.stringify(keys));
    } finally { process.stdout.write = orig; }
    assert.equal(chunks.length, 1, id);
    assert.deepEqual(JSON.parse(JSON.stringify(withheldAnswer(id))), JSON.parse(chunks[0]), id);
  }
  assert.equal(withheldAnswer('gemini'), null);
});

const BIN = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
function runHook(agent, event) {
  return spawnSync(process.execPath, [BIN, agent], {
    input: JSON.stringify(event), encoding: 'utf8',
    env: { ...process.env, ZN_STATS: 'off', ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_RESPOND_THROW: '1', HOME: require('node:os').tmpdir(), USERPROFILE: require('node:os').tmpdir() },
  });
}

for (const [agent, event] of [
  ['claude-code', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_response: { stdout: 'ORIGINAL-TOOL-OUTPUT' } }],
  ['codex', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_response: { stdout: 'ORIGINAL-TOOL-OUTPUT' } }],
  // Post-tool events with no event name: each agent's own shape.
  ['claude-code', { tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_response: { stdout: 'ORIGINAL-TOOL-OUTPUT' } }],
  ['codex', { tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_response: { stdout: 'ORIGINAL-TOOL-OUTPUT' } }],
  ['opencode', { hook: 'tool.execute.after', tool: 'bash', sessionID: 's1', args: { command: 'echo hi' }, output: 'ORIGINAL-TOOL-OUTPUT' }],
  ['copilot', { sessionId: 's1', toolName: 'bash', toolArgs: { command: 'echo hi' }, toolResult: { resultType: 'success', textResultForLlm: 'ORIGINAL-TOOL-OUTPUT' } }],
  ['cursor', { hook_event_name: 'postToolUse', tool_name: 'MCP:demo', tool_input: {}, tool_output: 'ORIGINAL-TOOL-OUTPUT' }],
]) {
  test('end to end, ' + agent + (event.hook_event_name ? ' ' + event.hook_event_name : ' post-tool event with no event name') + ': respond fails every time, the output is withheld, exit 0', () => {
    const r = runHook(agent, event);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes('ORIGINAL-TOOL-OUTPUT'));
    assert.deepEqual(JSON.parse(r.stdout), JSON.parse(JSON.stringify(withheldAnswer(agent))));
    assert.ok(r.stdout.includes(POST_WITHHELD) || r.stdout.includes(POST_CAP_NOTE));
  });
}
