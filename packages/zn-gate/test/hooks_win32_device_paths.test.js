'use strict';

process.env.ZN_STATS = 'off';

// A Windows device or volume path that names no drive is refused by the hook runner, for the agent's own write tool and for a
// generic MCP tool that carries it in an argument. Static checks only: the paths are strings given to the runner; nothing is opened.

const test = require('node:test');
const assert = require('node:assert/strict');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');

const adapter = getAdapter('claude-code');
const DEVICE_ENV = '\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\.env';
const DEVICE_DATA = '\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\data\\notes.txt';

function asPlatform(name, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: name });
  return Promise.resolve().then(fn).finally(() => Object.defineProperty(process, 'platform', real));
}
const asWindows = (fn) => asPlatform('win32', fn);

async function pre(tool_name, tool_input) {
  const ev = { session_id: 's', cwd: process.cwd(), permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_dev' };
  const res = await runner.handle(adapter, ev, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open' });
  const out = res.output && res.output.hookSpecificOutput;
  return { decision: out ? out.permissionDecision : 'none', reason: out ? out.permissionDecisionReason : '' };
}

test('Write of a drive-less device path ending in .env is refused (win32)', () => asWindows(async () => {
  const r = await pre('Write', { file_path: DEVICE_ENV, content: 'A=1\n' });
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /device or volume path/);
}));

test('a generic MCP tool with a drive-less device path in an argument is refused (win32)', () => asWindows(async () => {
  for (const args of [{ blob: DEVICE_DATA }, { nested: { list: [DEVICE_DATA] } }, { target: DEVICE_ENV }]) {
    const r = await pre('mcp__files__copy', args);
    assert.equal(r.decision, 'deny', JSON.stringify(args));
    assert.match(r.reason, /device or volume path/);
  }
}));

test('the same MCP call with an ordinary path is not refused for its path (win32)', () => asWindows(async () => {
  const r = await pre('mcp__files__copy', { blob: 'C:\\proj\\notes.txt' });
  assert.notEqual(r.decision, 'deny', r.reason);
}));

test('off Windows the same strings are ordinary text', () => asPlatform('linux', async () => {
  const r = await pre('mcp__files__copy', { blob: DEVICE_DATA });
  assert.notEqual(r.decision, 'deny', r.reason);
}));
