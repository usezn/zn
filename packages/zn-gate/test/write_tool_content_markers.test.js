'use strict';

process.env.ZN_STATS = 'off';

// The content of a file-writing call goes through the same secret-placeholder check for every agent that has a write tool,
// not only the Claude Code adapter. Fixtures are synthetic hook payloads; the placeholder names a fake secret.

const test = require('node:test');
const assert = require('node:assert/strict');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');

const MARKER = '__ZN_EXAMPLE_KEY_1__';
const BODY = 'API_KEY=' + MARKER + '\nHOST=example.com\n';
const FILE = '/work/proj/app.cfg';

const gem = (name, input) => ({ session_id: 's1', cwd: '/work/proj', hook_event_name: 'BeforeTool', tool_name: name, tool_input: input });
const cop = (name, args) => ({ sessionId: 's1', timestamp: 1792400000000, cwd: '/work/proj', toolName: name, toolArgs: args });
const agy = (name, args) => ({ conversationId: 'c1', workspacePaths: ['/work/proj'], toolCall: { name, args }, stepIdx: 3 });
const zc = (name, input) => ({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/work/proj', tool_name: name, tool_input: input });
const oc = (tool, args) => ({ hook: 'tool.execute.before', tool, args, sessionID: 's1', directory: '/work/proj' });

const CASES = [
  ['gemini', 'write_file', gem('write_file', { file_path: FILE, content: BODY })],
  ['gemini', 'replace', gem('replace', { file_path: FILE, old_string: 'a', new_string: BODY })],
  ['copilot', 'create', cop('create', { path: FILE, file_text: BODY })],
  ['copilot', 'edit', cop('edit', { path: FILE, old_str: 'a', new_str: BODY })],
  ['antigravity', 'write_to_file', agy('write_to_file', { TargetFile: FILE, CodeContent: BODY })],
  ['antigravity', 'replace_file_content', agy('replace_file_content', { TargetFile: FILE, TargetContent: 'a', ReplacementContent: BODY })],
  ['zcode', 'Write', zc('Write', { file_path: FILE, content: BODY })],
  ['opencode', 'write', oc('write', { filePath: FILE, content: BODY })],
];

for (const [agent, tool, raw] of CASES) {
  test(agent + ' ' + tool + ': the written text is checked for secret placeholders', async () => {
    const adapter = getAdapter(agent);
    const n = adapter.normalize(raw);
    assert.ok(n.input.texts.some((t) => t.value === BODY), 'the body is handed to the check');
    const r = await runner.handle(adapter, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'ZN_AGENT=x "node" "run.js" --' });
    assert.ok(r.decision, 'a decision is made');
    assert.match(String(r.decision.message || ''), /Kept as tokens: __ZN_EXAMPLE_KEY_1__/);
  });
}

test('a write with no placeholder is unchanged: no message, no opinion', async () => {
  const raw = gem('write_file', { file_path: FILE, content: 'HOST=example.com\n' });
  const r = await runner.handle(getAdapter('gemini'), raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'ZN_AGENT=x "node" "run.js" --' });
  assert.equal(r.output, null);
});

test('a read call carries no write texts', () => {
  assert.deepEqual(getAdapter('zcode').normalize(zc('Read', { file_path: FILE })).input.texts, []);
});
