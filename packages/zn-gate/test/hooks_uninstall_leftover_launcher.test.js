'use strict';
/*
 * `hooks uninstall` keeps the hook launcher (other Claude Code profiles may still call it) and the CLI names the
 * next step: `zn uninstall`. The launcher is named only while it is still on disk. Temporary folders only.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getAdapter } = require('../lib/agents');
const launcher = require('../lib/agents/launcher');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function machine(t) {
  const home = tempDir(t, 'zn-leftover-home-');
  const cwd = tempDir(t, 'zn-leftover-cwd-');
  return { home, cwd, env: { HOME: home, USERPROFILE: home, PATH: '', ZN_HOME: path.join(home, '.zn') } };
}

function call(m, fn, extra = {}) {
  return getAdapter('claude-code')[fn]({ scope: 'user', projectDir: m.cwd, home: m.home, env: m.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false, ...extra });
}

test('hooks uninstall keeps the launcher: leftoverLauncher names it until the machine-wide uninstall removes it', (t) => {
  const m = machine(t);
  const opts = { home: m.home, env: m.env };
  assert.equal(launcher.leftoverLauncher('claude-code', opts), null);

  call(m, 'install');
  const file = launcher.leftoverLauncher('claude-code', opts);
  assert.ok(file, 'the install writes the launcher');
  assert.equal(fs.existsSync(file), true);

  call(m, 'uninstall');
  assert.equal(fs.existsSync(file), true, 'a profile uninstall keeps the launcher');
  assert.equal(launcher.leftoverLauncher('claude-code', opts), file, 'and the CLI can name it as a leftover');

  call(m, 'install');
  call(m, 'uninstall', { removeLauncher: true });
  assert.equal(fs.existsSync(file), false, 'the machine-wide uninstall removes it');
  assert.equal(launcher.leftoverLauncher('claude-code', opts), null);
});

test('leftoverLauncher ignores an unknown agent and a file zn did not write', (t) => {
  const m = machine(t);
  assert.equal(launcher.leftoverLauncher('no-such-agent', { home: m.home, env: m.env }), null);
  const file = launcher.launcherFile('claude-code', { home: m.home, env: m.env });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\necho not zn\n');
  assert.equal(launcher.leftoverLauncher('claude-code', { home: m.home, env: m.env }), null);
});
