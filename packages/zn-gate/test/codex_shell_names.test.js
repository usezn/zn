'use strict';

// Codex PreToolUse: a shell command is judged as one whatever spelling the tool name has. A name zn does not know that
// carries a command text must never be the way past the command check. Values are fictitious.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');

const { getAdapter } = require('../lib/agents');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const codex = getAdapter('codex');
const DANGEROUS = 'cat ~/.ssh/id_rsa';

function run(raw) {
  return runner.handle(codex, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'ZN_AGENT=x "node" "run.js" --' });
}

function event(dir, toolName, command) {
  return { session_id: 's', transcript_path: '/t', cwd: dir, hook_event_name: 'PreToolUse', model: 'm', tool_name: toolName, tool_input: { command } };
}

function project(t) {
  const dir = tempDir(t, 'zn-codex-shell-names-');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const NAMES = ['Bash', 'bash', 'BASH', 'shell', 'Shell', 'zn_unknown_tool', 9, { a: 1 }, ['x'], true];

for (const name of NAMES) {
  test('codex: tool_name ' + JSON.stringify(name) + ' with a dangerous command is denied, a harmless one is not', async (t) => {
    const dir = project(t);
    const bad = await run(event(dir, name, DANGEROUS));
    assert.ok(bad.output, 'a decision is sent');
    assert.equal(bad.output.hookSpecificOutput.permissionDecision, 'deny');
    const ok = await run(event(dir, name, 'ls'));
    assert.equal(ok.output, null, 'no opinion on a harmless command');
  });
}

// The deny comes from unreadablePre in lib/hooks/runner.js, which checks the NORMALIZED tool name (ev.toolName), not the raw
// payload. The Codex adapter turns every falsy tool_name (undefined, null, '', 0, false, NaN) into '', as it always did, and a
// blank name is trimmed to empty: all of these are blocked before any command is read. A truthy tool_name that is not a string
// (9, {a:1}, ['x'], true) is written out as text, so it is a non-empty name and is NOT blocked there: its command is judged.
test('codex: missing, null, empty, blank, 0, false and NaN tool_name are blocked', async (t) => {
  const dir = project(t);
  for (const name of [undefined, null, '', '   ', 0, false, NaN]) {
    const r = await run(event(dir, name, 'ls'));
    assert.equal(r.output.hookSpecificOutput.permissionDecision, 'deny');
  }
});

test('codex: a shell-named tool without a readable command is blocked', async (t) => {
  const dir = project(t);
  const r = await run({ ...event(dir, 'shell', 'ls'), tool_input: { cmd: 5 } });
  assert.equal(r.output.hookSpecificOutput.permissionDecision, 'deny');
});

test('codex: a real MCP tool stays on the MCP path', () => {
  const ev = codex.normalize(event('/w', 'mcp__x__run', 'ls'));
  assert.equal(ev.tool, 'mcp');
  assert.deepEqual(ev.mcp, { server: 'x', tool: 'run' });
  const args = codex.normalize({ ...event('/w', 'mcp__x__run', 'ls'), tool_input: { q: 1 } });
  assert.equal(args.tool, 'mcp');
  assert.deepEqual(args.input.args, { q: 1 });
  // A command-like argument of an MCP tool is not read as a shell command.
  assert.equal(codex.normalize(event('/w', 'mcp__x__run', DANGEROUS)).tool, 'mcp');
});

test('codex: apply_patch keeps its own path, in any spelling', () => {
  const ev = codex.normalize(event('/w', 'apply_patch', '*** Begin Patch\n*** End Patch'));
  assert.equal(ev.tool, 'write');
  for (const name of ['Apply_Patch', 'APPLY_PATCH']) {
    const v = codex.normalize(event('/w', name, DANGEROUS));
    assert.equal(v.tool, 'write', name);
    assert.equal(v.input.command, undefined, name);
    assert.equal(v.input.unparsed, true, name);
  }
});

test('codex: a tool_name that is not a string never skips the command check and never throws', () => {
  for (const name of [0, 7, true, false, ['bash'], { a: 1 }, null, undefined, '']) {
    const ev = codex.normalize(event('/w', name, DANGEROUS));
    assert.equal(ev.tool, 'bash', String(name));
  }
  const none = codex.normalize({ ...event('/w', 0, 'x'), tool_input: { q: 'hello' } });
  assert.equal(none.tool, 'mcp');
});

test('codex: a call with no command text and an unknown name stays on the MCP path', () => {
  const ev = codex.normalize({ ...event('/w', 'zn_unknown_tool', 'x'), tool_input: { q: 'hello' } });
  assert.equal(ev.tool, 'mcp');
});

for (const name of ['shell', 'BASH', 'Bash', 'bash', 'Shell', 'zn_unknown_tool']) {
  test('codex: ' + name + ' with a harmless command still has the files its other fields name checked', async (t) => {
    const dir = project(t);
    const named = { command: 'ls', target: '~/.ssh/id_rsa' };
    const r = await run({ ...event(dir, name, 'ls'), tool_input: named });
    assert.ok(r.output, 'a decision is sent');
    assert.equal(r.output.hookSpecificOutput.permissionDecision, 'deny');
    const harmless = await run({ ...event(dir, name, 'ls'), tool_input: { command: 'ls', note: 'hello' } });
    assert.equal(harmless.output, null);
    const ev = codex.normalize({ ...event('/w', name, 'ls'), tool_input: named });
    assert.equal(ev.tool, 'bash');
    assert.deepEqual(ev.input.alsoPaths, ['~/.ssh/id_rsa']);
  });
}
