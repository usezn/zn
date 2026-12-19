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
