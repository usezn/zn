'use strict';
process.env.ZN_STATS = 'off';

// parseMaybeJson is internal to the Cursor adapter, so it is checked through normalize:
// beforeMCPExecution passes tool_input to it, and postToolUse passes the MCP tool_output.

const test = require('node:test');
const assert = require('node:assert/strict');
const cursor = require('../lib/agents/cursor');

const cu = (event, extra) => ({ conversation_id: 'conv-1', generation_id: 'gen-1', cwd: '/example/project', hook_event_name: event, ...extra });

test('a JSON string tool_input is parsed', () => {
  const ev = cursor.normalize(cu('beforeMCPExecution', { tool_name: 'lookup', mcp_server_name: 'docs', tool_input: '{"q":"hello","n":[1,2]}' }));
  assert.deepEqual(ev.input.args, { q: 'hello', n: [1, 2] });
});

test('a JSON string MCP tool_output is parsed', () => {
  const ev = cursor.normalize(cu('postToolUse', { tool_name: 'MCP:lookup', tool_output: '{"ok":true}' }));
  assert.deepEqual(ev.output, { ok: true });
});

test('a plain string comes back unchanged', () => {
  for (const s of ['just some text', '{not json', '']) {
    const ev = cursor.normalize(cu('beforeMCPExecution', { tool_name: 'lookup', mcp_server_name: 'docs', tool_input: s }));
    assert.equal(ev.input.args, s);
  }
  const post = cursor.normalize(cu('postToolUse', { tool_name: 'MCP:lookup', tool_output: 'plain output' }));
  assert.equal(post.output, 'plain output');
});

test('a value that is not a string is passed through as is', () => {
  const obj = { q: 'hello' };
  const ev = cursor.normalize(cu('beforeMCPExecution', { tool_name: 'lookup', mcp_server_name: 'docs', tool_input: obj }));
  assert.equal(ev.input.args, obj);
  const none = cursor.normalize(cu('beforeMCPExecution', { tool_name: 'lookup', mcp_server_name: 'docs' }));
  assert.equal(none.input.args, undefined);
});

test('a file read payload gives a read event with the file path', () => {
  const ev = cursor.normalize(cu('beforeReadFile', { file_path: '/example/project/src/index.js', content: 'x' }));
  assert.equal(ev.event, 'pre_tool');
  assert.equal(ev.tool, 'read');
  assert.equal(ev.toolName, 'Read');
  assert.deepEqual(ev.input, { path: '/example/project/src/index.js', texts: [] });
  assert.equal(ev.hookEvent, 'beforeReadFile');
  assert.equal(ev.sessionId, 'conv-1');
  assert.equal(ev.cwd, '/example/project');
});

test('a shell payload gives a shell event with the command text', () => {
  const ev = cursor.normalize(cu('beforeShellExecution', { command: 'ls -la' }));
  assert.equal(ev.event, 'pre_tool');
  assert.equal(ev.tool, 'bash');
  assert.equal(ev.toolName, 'Shell');
  assert.deepEqual(ev.input, { command: 'ls -la', texts: [] });
});

test('a shell payload without a string command has no command text', () => {
  const ev = cursor.normalize(cu('beforeShellExecution', { command: 42 }));
  assert.equal(ev.tool, 'bash');
  assert.equal(ev.input.command, undefined);
});

test('a prompt payload gives a prompt event', () => {
  const ev = cursor.normalize(cu('beforeSubmitPrompt', { prompt: 'rename this function' }));
  assert.equal(ev.event, 'user_prompt');
  assert.equal(ev.tool, null);
  assert.deepEqual(ev.input, { prompt: 'rename this function' });
  const empty = cursor.normalize(cu('beforeSubmitPrompt', {}));
  assert.deepEqual(empty.input, { prompt: '' });
});

test('an unknown event name keeps the base fields and has a null event', () => {
  const raw = cu('afterSomethingNew', { extra: 1 });
  assert.deepEqual(cursor.normalize(raw), { cwd: '/example/project', sessionId: 'conv-1', raw, hookEvent: 'afterSomethingNew', event: null });
});

test('a payload that is not an object gives null', () => {
  for (const v of [null, undefined, 'beforeReadFile', 7]) assert.equal(cursor.normalize(v), null);
});
