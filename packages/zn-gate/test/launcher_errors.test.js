'use strict';

// lib/agents/launcher.js: windowsScript and writeLauncher refuse a bad agent id
// with "zn: bad agent id <id>" before they build a script or write a file.
// Values are fake; files live in temporary directories.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const launcher = require('../lib/agents/launcher');

const BAD_IDS = ['', 'Codex', 'codex1', 'co dex', '../codex', 'codex_x'];

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-launcher-errors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('windowsScript refuses a bad agent id with an Error and its text', () => {
  for (const id of BAD_IDS) {
    assert.throws(
      () => launcher.windowsScript(id, 'PreToolUse', 'C:\\example\\node.exe', 'C:\\example\\runner.js'),
      (e) => e instanceof Error && e.message === 'zn: bad agent id ' + id,
      JSON.stringify(id),
    );
  }
});

test('windowsScript checks the agent id before it returns null for a path it cannot quote', () => {
  assert.equal(launcher.windowsScript('codex', 'PreToolUse', "C:\\O'Example\\node.exe", 'C:\\example\\runner.js'), null);
  assert.throws(
    () => launcher.windowsScript('Bad', 'PreToolUse', "C:\\O'Example\\node.exe", 'C:\\example\\runner.js'),
    { name: 'Error', message: 'zn: bad agent id Bad' },
  );
});

test('writeLauncher refuses a bad agent id with an Error and writes no launcher file', (t) => {
  const home = tempHome(t);
  const runner = path.join(home, 'runner.js');
  fs.writeFileSync(runner, '// fake runner\n');
  const opts = { env: {}, home, runnerDigest: 'ab'.repeat(32), manifest: '' };
  for (const id of ['Codex', 'codex1', 'codex_x']) {
    assert.throws(
      () => launcher.writeLauncher(id, process.execPath, runner, opts),
      (e) => e instanceof Error && e.message === 'zn: bad agent id ' + id,
      id,
    );
    assert.equal(fs.existsSync(launcher.launcherFile(id, opts)), false, id);
  }
});
