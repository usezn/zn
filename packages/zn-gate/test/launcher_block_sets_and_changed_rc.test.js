'use strict';

// lib/agents/launcher.js: the block event sets (BLOCK_EXIT, BLOCK_JSON and the
// per-agent choice made by blockExit and blockJson), the CHANGED_RC exit status
// and the parts of unsafeDirMessage that other tests do not pin. Values are
// fake; files live in temporary directories.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const launcher = require('../lib/agents/launcher');
const { tempDir } = require('./helpers/tmp');

const sorted = (set) => [...set].sort();
const KNOWN = ['claude-code', 'cursor', 'gemini', 'antigravity', 'zcode'];

test('BLOCK_EXIT holds PreToolUse and UserPromptSubmit only', () => {
  assert.ok(launcher.BLOCK_EXIT instanceof Set);
  assert.deepEqual(sorted(launcher.BLOCK_EXIT), ['PreToolUse', 'UserPromptSubmit']);
});

test('BLOCK_JSON holds PermissionRequest only, and shares no event with BLOCK_EXIT', () => {
  assert.ok(launcher.BLOCK_JSON instanceof Set);
  assert.deepEqual(sorted(launcher.BLOCK_JSON), ['PermissionRequest']);
  for (const e of launcher.BLOCK_JSON) assert.equal(launcher.BLOCK_EXIT.has(e), false, e);
});

test('blockExit gives each known agent its own events', () => {
  assert.deepEqual(sorted(launcher.blockExit('claude-code')), ['PreToolUse', 'UserPromptExpansion', 'UserPromptSubmit']);
  assert.deepEqual(sorted(launcher.blockExit('cursor')),
    ['beforeMCPExecution', 'beforeReadFile', 'beforeShellExecution', 'beforeSubmitPrompt', 'preToolUse']);
  assert.deepEqual(sorted(launcher.blockExit('gemini')), ['BeforeTool']);
  assert.deepEqual(sorted(launcher.blockExit('antigravity')), ['PreToolUse']);
  assert.deepEqual(sorted(launcher.blockExit('zcode')), ['PermissionRequest', 'PreToolUse', 'UserPromptSubmit']);
});

test('blockExit falls back to BLOCK_EXIT for any other agent id', () => {
  for (const id of ['codex', 'opencode', 'copilot', 'example-agent', '', undefined]) {
    assert.equal(launcher.blockExit(id), launcher.BLOCK_EXIT, String(id));
  }
});

test('no agent blocks on PostToolUse or postToolUse, which only observe', () => {
  for (const id of [...KNOWN, 'codex']) {
    const events = launcher.blockExit(id);
    assert.equal(events.has('PostToolUse'), false, id);
    assert.equal(events.has('postToolUse'), false, id);
    assert.equal(launcher.blockJson(id).has('PostToolUse'), false, id);
  }
});

test('blockJson is empty for every known agent and BLOCK_JSON for any other', () => {
  for (const id of KNOWN) assert.equal(launcher.blockJson(id).size, 0, id);
  for (const id of ['codex', 'opencode', 'example-agent', undefined]) {
    assert.equal(launcher.blockJson(id), launcher.BLOCK_JSON, String(id));
  }
});

test('a known agent never lists the same event in both its exit and JSON sets', () => {
  for (const id of [...KNOWN, 'codex']) {
    for (const e of launcher.blockJson(id)) assert.equal(launcher.blockExit(id).has(e), false, id + ' ' + e);
  }
});

test('CHANGED_RC is 86: a valid exit status that is not success, failure or the block status 2', () => {
  assert.equal(launcher.CHANGED_RC, 86);
  assert.ok(Number.isInteger(launcher.CHANGED_RC));
  assert.ok(launcher.CHANGED_RC > 2 && launcher.CHANGED_RC < 126);
});

test('the Unix launcher maps the CHANGED_RC status to the changed branch', (t) => {
  const dir = tempDir(t, 'zn-launcher-rc-');
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, '// fake runner\n');
  const script = launcher.unixScript('codex', process.execPath, runner, { runnerDigest: 'ab'.repeat(32), manifest: '' });
  assert.ok(script.includes('case $ZN_RC in ' + launcher.CHANGED_RC + ') ZN_RAN=; ZN_CHANGED=1 ;; esac'));
  assert.ok(script.includes('Status ' + launcher.CHANGED_RC + ' means it changed and nothing of it ran.'));
  assert.ok(script.includes('process.exit(' + launcher.CHANGED_RC + ')'));
});

test('unsafeDirMessage puts the reason and the fix in order, each once', () => {
  const opts = { fs: { lstatSync() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); } }, env: {}, user: 'example' };
  const msg = launcher.unsafeDirMessage('/srv/example/hooks', 'other users can write to it (mode 777)', 'To close it, run `chmod g-w,o-w /srv/example/hooks`.', opts);
  assert.ok(msg.startsWith('zn will not keep its hook launcher in /srv/example/hooks: other users can write to it (mode 777). '));
  const why = msg.indexOf('The launcher runs on every tool call');
  const fix = msg.indexOf('To close it, run `chmod g-w,o-w /srv/example/hooks`. ');
  const rules = msg.indexOf('Use a folder that you own');
  assert.ok(why > 0 && fix > why && rules > fix);
  assert.equal(msg.split('To close it').length, 2);
  assert.match(msg, /\(\/tmp and shared folders do not qualify, even with the sticky bit\)\./);
  assert.ok(msg.endsWith(' Or unset ZN_HOOK_DIR to use ~/.zn/hooks.'));
});

test('unsafeDirMessage treats an empty fix as no fix and gives the same text for the same input', () => {
  const opts = { fs: { lstatSync() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); } }, env: {}, user: 'example' };
  const a = launcher.unsafeDirMessage('/srv/example', 'it is a link', '', opts);
  const b = launcher.unsafeDirMessage('/srv/example', 'it is a link', undefined, opts);
  assert.equal(a, b);
  assert.ok(a.includes('could run commands as you. Use a folder that you own'));
  assert.equal(launcher.unsafeDirMessage('/srv/example', 'it is a link', '', opts), a);
});
