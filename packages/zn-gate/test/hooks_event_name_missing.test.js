'use strict';

// A hook event whose name is missing, null or renamed must not let a call through unchecked, whatever installed the hook
// (user launcher, project install, plugin): without ZN_HOOK_EVENT the runner judges the payload by its shape as the most
// protective kind. Commands are made-up strings, never run.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RUNNER = path.resolve(__dirname, '..', 'lib', 'hooks', 'runner.js');
const created = [];
after(() => { for (const d of created) fs.rmSync(d, { recursive: true, force: true }); });
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-evname-'));
created.push(home);

function run(agent, payload) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn'), ZN_LOCAL_ONLY: '1', ZN_HOOK_FAIL_MODE: '', CLAUDE_PLUGIN_ROOT: '' };
  delete env.ZN_HOOK_EVENT;
  return spawnSync(process.execPath, [RUNNER, agent], { input: JSON.stringify(payload), encoding: 'utf8', env });
}
const denied = (r) => r.status === 2 || /"deny"|"permissionDecision":\s*"deny"|"continue":\s*false/.test(r.stdout);

const BAD = 'cat ~/.ssh/id_rsa';
const OK = 'echo hello';
const claudeLike = (extra, command) => ({ cwd: home, session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });
const cursorShell = (extra, command) => ({ cwd: home, conversation_id: 'c1', command, ...extra });

const VARIANTS = [
  ['missing', {}],
  ['null', { hook_event_name: null }],
  ['renamed', { hookEventName: 'PreToolUse', event_name: 'PreToolUse' }],
  ['empty', { hook_event_name: '' }],
];

for (const agent of ['claude-code', 'codex']) {
  for (const [label, extra] of VARIANTS) {
    test(agent + ': event name ' + label + ', dangerous command is blocked, no ZN_HOOK_EVENT', () => {
      const r = run(agent, claudeLike(extra, BAD));
      assert.ok(denied(r), 'status ' + r.status + ' out ' + r.stdout + ' err ' + r.stderr);
    });
    test(agent + ': event name ' + label + ', benign command is allowed', () => {
      const r = run(agent, claudeLike(extra, OK));
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!denied(r), r.stdout);
    });
  }
}

for (const [label, extra] of VARIANTS) {
  test('cursor: event name ' + label + ', dangerous shell command is blocked, no ZN_HOOK_EVENT', () => {
    const r = run('cursor', cursorShell(extra, BAD));
    assert.ok(denied(r), 'status ' + r.status + ' out ' + r.stdout + ' err ' + r.stderr);
  });
  test('cursor: event name ' + label + ', benign shell command is allowed', () => {
    const r = run('cursor', cursorShell(extra, OK));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!denied(r), r.stdout);
  });
}

// An MCP call nested deeper than zn reads its arguments is refused (fictitious tool and server names).
const deepArgs = () => { let a = { path: 'notes.txt' }; for (let i = 0; i < 200; i++) a = { a }; return JSON.stringify(a); };
const cursorMcp = (extra) => ({ cwd: home, conversation_id: 'c1', tool_name: 'write_file', mcp_server_name: 'example-fs', tool_input: deepArgs(), ...extra });

test('cursor: an MCP call without a name is judged as the MCP call, also when it carries the server command', () => {
  for (const [label, extra] of VARIANTS) {
    for (const withCommand of [false, true]) {
      const r = run('cursor', cursorMcp(withCommand ? { ...extra, command: 'npx example-mcp-server' } : extra));
      assert.ok(denied(r), label + ' command=' + withCommand + ' status ' + r.status + ' out ' + r.stdout);
    }
  }
  const named = run('cursor', cursorMcp({ hook_event_name: 'beforeMCPExecution' }));
  assert.ok(denied(named), 'named control');
  const ok = run('cursor', { cwd: home, conversation_id: 'c1', tool_name: 'read_file', mcp_server_name: 'example-fs', command: 'npx example-mcp-server', tool_input: '{"path":"notes.txt"}' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(!denied(ok), ok.stdout);
});

test('a named event keeps its behaviour: an unknown name string still passes with a note', () => {
  const r = run('claude-code', claudeLike({ hook_event_name: 'PreToolUseV2' }, OK));
  assert.equal(r.status, 0);
  assert.ok(!denied(r));
});

test('missing event name and nothing to check (no tool, command or prompt) still passes with a note', () => {
  for (const agent of ['claude-code', 'codex', 'cursor']) {
    const r = run(agent, { cwd: home });
    assert.equal(r.status, 0, agent + ' ' + r.stderr);
    assert.ok(!denied(r), agent);
  }
});
