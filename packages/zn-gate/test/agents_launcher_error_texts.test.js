'use strict';

// lib/agents/launcher.js: the error texts for a bad agent id, a bad runner
// digest and unsafe text in the project hook are thrown for the right input and
// for no other. Values are fake; files live in temporary directories.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const launcher = require('../lib/agents/launcher');

function tempRunner(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-launcher-texts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = path.join(dir, 'runner.js');
  fs.writeFileSync(runner, '// fake runner\n');
  return runner;
}

const BAD_IDS = ['', 'Codex', 'codex1', 'co dex', 'codex\n', '../codex', 'codex;x', 'codex_x'];

test('a bad agent id is refused with its text by every entry point that takes one', (t) => {
  const runner = tempRunner(t);
  for (const id of BAD_IDS) {
    const msg = 'zn: bad agent id ' + id;
    assert.throws(() => launcher.unixScript(id, process.execPath, runner, { runnerDigest: 'ab'.repeat(32) }), { message: msg }, JSON.stringify(id));
    assert.throws(() => launcher.projectShCommand(id, 'PreToolUse'), { message: msg }, JSON.stringify(id));
    assert.throws(() => launcher.projectWindowsScript(id, 'PreToolUse'), { message: msg }, JSON.stringify(id));
  }
});

test('a lower-case agent id with dashes is not refused as a bad agent id', (t) => {
  const runner = tempRunner(t);
  for (const id of ['codex', 'claude-code', 'a', 'x-y-z']) {
    assert.doesNotThrow(() => launcher.unixScript(id, process.execPath, runner, { runnerDigest: 'ab'.repeat(32) }), id);
  }
});

test('a bad runner digest is refused with its text', (t) => {
  const runner = tempRunner(t);
  for (const digest of ['not hex', 'ABCDEF', 'ab\n', "ab'cd", 'xyz', 12, null, {}, ['ab']]) {
    assert.throws(() => launcher.unixScript('codex', process.execPath, runner, { runnerDigest: digest }), { message: 'zn: bad runner digest' }, JSON.stringify(digest));
  }
});

test('a lower-case hex digest is accepted when the launcher is written; an empty one (unreadable runner file, see runnerSha) is written too, and the launcher then refuses to run the runner (see hooks_launcher_integrity.test.js)', (t) => {
  const runner = tempRunner(t);
  for (const digest of ['', '0', 'ab'.repeat(32), '0123456789abcdef']) {
    assert.doesNotThrow(() => launcher.unixScript('codex', process.execPath, runner, { runnerDigest: digest }), digest);
  }
});

test('the digest of the runner file itself is accepted when none is given', (t) => {
  const runner = tempRunner(t);
  const text = launcher.unixScript('codex', process.execPath, runner);
  assert.match(text, new RegExp("^ZN_SHA='" + launcher.runnerSha(runner) + "'$", 'm'));
});

test('the bad agent id check comes before the digest check', (t) => {
  const runner = tempRunner(t);
  assert.throws(() => launcher.unixScript('Bad', process.execPath, runner, { runnerDigest: 'zz' }), { message: 'zn: bad agent id Bad' });
});

test('the project hook texts are safe for every agent, so the unsafe text error is never thrown', () => {
  for (const id of ['antigravity', 'copilot', 'cursor', 'gemini', 'codex', 'claude-code']) {
    assert.doesNotThrow(() => launcher.projectShCommand(id, 'PreToolUse'), id);
    assert.doesNotThrow(() => launcher.projectWindowsScript(id, 'PreToolUse'), id);
  }
});

test('the Windows launcher script refuses a bad agent id with the same text', (t) => {
  const runner = tempRunner(t);
  for (const id of BAD_IDS) {
    assert.throws(() => launcher.windowsScript(id, 'PreToolUse', process.execPath, runner, { runnerDigest: 'ab'.repeat(32) }), { message: 'zn: bad agent id ' + id }, JSON.stringify(id));
  }
  assert.doesNotThrow(() => launcher.windowsScript('codex', 'PreToolUse', process.execPath, runner, { runnerDigest: 'ab'.repeat(32) }));
});

test('the bad agent id check comes before the event name check in the project hooks', () => {
  assert.throws(() => launcher.projectShCommand('Bad', 'Pre Tool'), { message: 'zn: bad agent id Bad' });
  assert.throws(() => launcher.projectWindowsScript('Bad', 'Pre Tool'), { message: 'zn: bad agent id Bad' });
});

test('a bad event name with a good agent id throws only the bad event name text', () => {
  for (const event of ['Pre Tool', 'Pre-Tool', 'Tool1', '']) {
    assert.throws(() => launcher.projectShCommand('codex', event), { message: 'zn: bad event name' }, JSON.stringify(event));
    assert.throws(() => launcher.projectWindowsScript('codex', event), { message: 'zn: bad event name' }, JSON.stringify(event));
  }
});

test('a good digest with a bad manifest throws the manifest text, not the digest text', (t) => {
  const runner = tempRunner(t);
  assert.throws(() => launcher.unixScript('codex', process.execPath, runner, { runnerDigest: 'ab'.repeat(32), manifest: 'lib/a.js=short' }), { message: 'zn: bad manifest' });
});

test('the bad runner digest check comes before the manifest check', (t) => {
  const runner = tempRunner(t);
  assert.throws(() => launcher.unixScript('codex', process.execPath, runner, { runnerDigest: 'XYZ', manifest: 'lib/a.js=short' }), { message: 'zn: bad runner digest' });
});

test('a runner file that cannot be read gives an empty digest, which is not refused as a bad runner digest', (t) => {
  const runner = tempRunner(t);
  const gone = path.join(path.dirname(runner), 'missing-runner.js');
  assert.equal(launcher.runnerSha(gone), '');
  assert.doesNotThrow(() => launcher.unixScript('codex', process.execPath, gone));
});

test('writeLauncher passes the bad agent id and bad runner digest texts through and leaves no launcher file', (t) => {
  const runner = tempRunner(t);
  const home = path.dirname(runner);
  const env = { ZN_HOME: path.join(home, '.zn'), PATH: process.env.PATH };
  assert.throws(() => launcher.writeLauncher('Codex', process.execPath, runner, { env, home, runnerDigest: 'ab'.repeat(32) }), { message: 'zn: bad agent id Codex' });
  assert.throws(() => launcher.writeLauncher('codex', process.execPath, runner, { env, home, runnerDigest: 'not hex' }), { message: 'zn: bad runner digest' });
  for (const id of ['Codex', 'codex']) assert.equal(fs.existsSync(launcher.launcherFile(id, { env, home })), false, id);
});
