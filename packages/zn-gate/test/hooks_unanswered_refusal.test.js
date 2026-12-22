'use strict';
process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { listAdapters } = require('../lib/agents');
const { writeTexts } = require('../lib/agents/write-texts');

const BIN = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-unanswered-'));
const PROJECT = path.join(HOME, 'project');
fs.mkdirSync(PROJECT);
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const CHILD = { timeout: 20000 };

/* Runs the real runner. `input` is the event as JSON text, so a deep value never has to go through JSON.stringify here. */
function run(agent, input, extra = {}) {
  const env = { ...process.env, ZN_STATS: 'off', HOME, USERPROFILE: HOME, ...extra };
  for (const k of ['ZN_HOME', 'ZN_HOOK_ACK', 'ZN_HOOK_EVENT', 'COPILOT_HOME', 'CLAUDE_CONFIG_DIR']) delete env[k];
  const r = spawnSync(process.execPath, [BIN, agent], { input, encoding: 'utf8', env, cwd: PROJECT, timeout: 15000 });
  assert.equal(r.error, undefined, agent + ': the hook did not end in time');
  return r;
}

const answerOf = (r) => {
  try { return JSON.parse(r.stdout); } catch (_) { return null; }
};

/* True when the agent reads this run as a block. */
function refused(agent, r) {
  const o = answerOf(r);
  if (agent === 'antigravity') return r.status === 0 && !!o && o.decision === 'deny';
  if (agent === 'gemini') return !!o && o.decision === 'deny';
  if (agent === 'copilot') return !!o && o.permissionDecision === 'deny';
  // The OpenCode plugin blocks on a deny and on no answer at all; only another action lets the call go.
  if (agent === 'opencode') return o ? o.action === 'deny' : r.stdout === '';
  if (r.status === 2) return true;
  if (agent === 'cursor') return !!o && o.permission === 'deny';
  return !!o && !!o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision === 'deny';
}

const TARGET = path.join(HOME, '.zn', 'config.json');
const MARK = '"__DEEP__"';
const deepList = (n) => '['.repeat(n) + ']'.repeat(n);
const withDeep = (event, n) => JSON.stringify(event).replace(MARK, deepList(n));

// One write to zn's own settings file per agent, with one more argument to hold the nested value.
const WRITES = {
  'claude-code': [{ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: TARGET, content: '{}', extra: '__DEEP__' } }],
  codex: [{ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Add File: ' + TARGET + '\n+{}\n*** End Patch', extra: '__DEEP__' } }],
  cursor: [
    { hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { file_path: TARGET, content: '{}', extra: '__DEEP__' } },
    { hook_event_name: 'beforeMCPExecution', tool_name: 'write', mcp_server_name: 'files', tool_input: { path: TARGET, extra: '__DEEP__' } },
  ],
  copilot: [
    { toolName: 'create', toolArgs: { path: TARGET, file_text: '{}', extra: '__DEEP__' } },
    { hook_event_name: 'PreToolUse', tool_name: 'create', tool_input: { path: TARGET, file_text: '{}', extra: '__DEEP__' } },
  ],
  gemini: [{ hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: TARGET, content: '{}', extra: '__DEEP__' } }],
  antigravity: [{ toolCall: { name: 'write_to_file', args: { TargetFile: TARGET, CodeContent: '{}', extra: '__DEEP__' } } }],
  opencode: [{ hook: 'tool.execute.before', tool: 'write', args: { filePath: TARGET, content: '{}', extra: '__DEEP__' } }],
  zcode: [{ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: TARGET, content: '{}', extra: '__DEEP__' } }],
};

test('every agent has a case here', () => {
  assert.deepEqual(Object.keys(WRITES).sort(), [...listAdapters()].sort());
});

for (const [agent, events] of Object.entries(WRITES)) {
  test(agent + ': a write with a deeply nested argument is refused', CHILD, () => {
    for (const event of events) {
      for (const n of [2000, 5000]) {
        const r = run(agent, withDeep(event, n));
        assert.ok(refused(agent, r), agent + ' at ' + n + ': status ' + r.status + ', stdout ' + r.stdout.slice(0, 200));
      }
    }
  });

  test(agent + ': a call is refused when reading the event fails', CHILD, () => {
    const fault = { ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_NORMALIZE_THROW: '1' };
    for (const event of events) {
      const r = run(agent, withDeep(event, 1), fault);
      assert.ok(refused(agent, r), agent + ': status ' + r.status + ', stdout ' + r.stdout.slice(0, 200));
      assert.notEqual(r.stdout + r.stderr, '');
    }
  });
}

test('the refusal holds when zn is set to pass calls while it is unavailable', CHILD, () => {
  fs.mkdirSync(path.join(HOME, '.zn'), { recursive: true });
  fs.writeFileSync(TARGET, JSON.stringify({ hooks: { whenUnavailable: 'allow' } }));
  try {
    for (const agent of ['claude-code', 'gemini', 'copilot']) {
      const r = run(agent, withDeep(WRITES[agent][0], 1), { ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_NORMALIZE_THROW: '1' });
      assert.ok(refused(agent, r), agent + ': status ' + r.status + ', stdout ' + r.stdout.slice(0, 200));
    }
  } finally {
    fs.rmSync(TARGET);
  }
});

test('an unread event that takes no refusal keeps its own answer', CHILD, () => {
  const fault = { ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_NORMALIZE_THROW: '1' };
  // A Stop check never blocks.
  for (const agent of ['claude-code', 'codex']) {
    const r = run(agent, JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: 'done' }), fault);
    assert.equal(r.status, 0, agent);
    assert.match(answerOf(r).systemMessage, /could not check the last answer/);
  }
  // Events with no decision to take.
  for (const [agent, name] of [['claude-code', 'PermissionRequest'], ['claude-code', 'InstructionsLoaded'], ['codex', 'SessionStart']]) {
    const r = run(agent, JSON.stringify({ hook_event_name: name }), fault);
    assert.equal(r.status, 0, name);
    assert.equal(r.stdout, '', name);
  }
  // A tool that already ran: the output is withheld.
  const post = run('claude-code', JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_response: { stdout: 'hello output' } }), fault);
  assert.equal(post.status, 0);
  assert.equal(answerOf(post).hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.ok(!post.stdout.includes('hello output'));
});

test('writeTexts stops on lists nested past its limit and marks the call unreadable', () => {
  let v = [];
  for (let i = 0; i < 100000; i++) v = [v];
  assert.equal(writeTexts({ content: 'x', extra: v }, ['content']).bad, true);
  const ok = writeTexts({ extra: [[{ old_string: 'a' }]] }, ['old_string']);
  assert.equal(ok.bad, undefined);
  assert.equal(ok.length, 1);
});

const names = (n) => Array.from({ length: n }, (_, i) => 'f' + i).join(' ');
const NAME_LISTS = {
  gemini: (v) => ({ hook_event_name: 'BeforeTool', tool_name: 'read_file', tool_input: { file_path: v } }),
  copilot: (v) => ({ toolName: 'view', toolArgs: { path: v } }),
  antigravity: (v) => ({ toolCall: { name: 'view_file', args: { AbsolutePath: v } } }),
  'claude-code': (v) => ({ hook_event_name: 'PreToolUse', tool_name: 'mcp__files__read', tool_input: { path: v } }),
};

for (const [agent, event] of Object.entries(NAME_LISTS)) {
  test(agent + ': a call that names too many files is refused in time', CHILD, () => {
    const r = run(agent, JSON.stringify(event(names(14000))));
    assert.ok(refused(agent, r), agent + ': status ' + r.status + ', stdout ' + r.stdout.slice(0, 200));
    assert.match(r.stdout, /more than 500 files/);
  });

  test(agent + ': a list of names under the limit is still checked and passes', CHILD, () => {
    for (const v of [names(400), Array(5000).fill('notes.txt').join(' ')]) {
      const r = run(agent, JSON.stringify(event(v)));
      assert.ok(!refused(agent, r), agent + ': ' + r.stdout.slice(0, 200));
      assert.equal(r.status, 0);
    }
  });
}
