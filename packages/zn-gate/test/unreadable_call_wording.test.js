'use strict';

process.env.ZN_STATS = 'off';

// A call zn cannot read to the end is blocked with the same cause and the same next step in every agent: the
// arguments are too nested, hold too many values, or contain a file: address zn cannot turn into a path.

const test = require('node:test');
const assert = require('node:assert/strict');
const runner = require('../lib/hooks/runner');
const { getAdapter } = require('../lib/agents');
const messages = require('../lib/messages');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');

const nested = (levels) => JSON.parse('{"a":'.repeat(levels) + '1' + '}'.repeat(levels));
const CAUSE = /nested deeper than 6 levels, hold more than \d+ values, or contain a file: address/;
const NEXT = /Next step: ask the agent to send the call again with flatter arguments and each file named as a plain path\./;

async function blockText(agentId, raw) {
  const res = await runner.handle(getAdapter(agentId), raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'ZN_AGENT=x "node" "run.js" --' });
  return JSON.stringify(res.output || res.decision);
}

function assertSameWording(text) {
  assert.match(text, /could not read a file address in this call/);
  assert.match(text, CAUSE);
  assert.match(text, NEXT);
  assert.doesNotMatch(text, /changed the format/);
}

test('the unreadable-call texts are defined once, ahead of the typed-command helper', () => {
  assert.match(messages.UNREADABLE_FILE_ADDRESS, CAUSE);
  assert.match(messages.UNREADABLE_MCP_ARGUMENTS, CAUSE);
});

test('Copilot: a call with arguments nested too deep gets the shared cause and next step', async () => {
  const raw = { sessionId: 's1', timestamp: 1792400000000, cwd: '/work/proj', toolName: 'future_tool', toolArgs: { x: nested(9) } };
  assertSameWording(await blockText('copilot', raw));
  const file = { sessionId: 's1', timestamp: 1792400000000, cwd: '/work/proj', toolName: 'view', toolArgs: { path: 'file:///', extra: nested(9) } };
  assertSameWording(await blockText('copilot', file));
});

test('ZCode: a call with arguments nested too deep gets the shared cause and next step', async () => {
  const raw = { hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/work/proj', tool_name: 'future_tool', tool_input: { x: nested(9) } };
  assertSameWording(await blockText('zcode', raw));
});

test('Gemini CLI: a call with arguments nested too deep gets the shared cause and next step', async () => {
  const raw = { hook_event_name: 'BeforeTool', session_id: 's1', timestamp: 't', cwd: '/work/proj', tool_name: 'future_tool', tool_input: { x: nested(9) } };
  assertSameWording(await blockText('gemini', raw));
});

test('Antigravity: a call with arguments nested too deep gets the shared cause and next step', async () => {
  const raw = { conversationId: 'c1', workspacePaths: ['/work/proj'], toolCall: { name: 'future_tool', args: { x: nested(9) } }, stepIdx: 3 };
  assertSameWording(await blockText('antigravity', raw));
});
