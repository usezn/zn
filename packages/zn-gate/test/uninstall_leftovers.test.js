'use strict';

// zn-gate uninstall also takes away what zn itself left behind: the static hook launcher program, the session memory of the
// hooks, empty OpenCode plugin folders and a project settings file that zn emptied. Only zn's own names and marks count, a
// folder goes only when it is empty, and nothing else is touched. Everything runs in temporary folders.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('../lib/agents');
const { dispatch } = require('../lib/broker/cli');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function machine(t) {
  const home = tempDir(t, 'zn-leftovers-home-');
  const cwd = tempDir(t, 'zn-leftovers-cwd-');
  return { home, cwd, env: { HOME: home, USERPROFILE: home, PATH: '' } };
}

function io(m, extra = {}) {
  let out = '';
  const o = {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: () => {} },
    stdin: { isTTY: true },
    env: m.env, home: m.home, cwd: m.cwd, human: true, claude: null, ancestry: () => null,
    envList: [],
    confirm: async () => true,
    ...extra,
  };
  return { o, out: () => out };
}

const install = (m, id, scope = 'user') => getAdapter(id).install({
  scope, projectDir: m.cwd, home: m.home, env: m.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false,
});

const hooksDir = (m) => path.join(m.home, '.zn', 'hooks');
const stateDir = (m) => path.join(m.home, '.zn', 'state');
const staticFile = (m) => path.join(hooksDir(m), 'zn-hook-launcher');
const launcherOf = (m, id) => path.join(hooksDir(m), 'zn-hook-' + id + '.sh');
const STATE = ['config-change-0123456789abcdef.json', 'instructions-loaded-fedcba9876543210.json'];

// A stand-in for the prebuilt program: an ELF header and the text that only zn's launcher carries.
function fakeStatic(m) {
  fs.mkdirSync(hooksDir(m), { recursive: true });
  fs.writeFileSync(staticFile(m), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from('zn: its hook failed, so this was blocked.')]));
}

function fakeState(m) {
  fs.mkdirSync(stateDir(m), { recursive: true });
  for (const n of STATE) fs.writeFileSync(path.join(stateDir(m), n), '[]');
}

test('uninstall removes the static launcher, the session memory and the empty folders they leave', async (t) => {
  const m = machine(t);
  fs.mkdirSync(path.join(m.home, '.claude'), { recursive: true });
  install(m, 'claude-code');
  fakeStatic(m);
  fakeState(m);
  const dry = io(m);
  assert.equal(await dispatch('uninstall', ['--dry-run'], dry.o), 0);
  assert.ok(dry.out().includes(staticFile(m)), dry.out());
  assert.match(dry.out(), /session memory of zn's hooks \(2 files/);
  assert.ok(fs.existsSync(staticFile(m)), 'a dry run changes nothing');
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  assert.match(c.out(), /static launcher removed/);
  assert.match(c.out(), /Removed the session memory/);
  assert.equal(fs.existsSync(hooksDir(m)), false, 'the hooks folder is empty and goes');
  assert.equal(fs.existsSync(stateDir(m)), false, 'the state folder is empty and goes');
  assert.equal(fs.existsSync(path.join(m.home, '.zn')), true, 'the .zn folder itself stays');
});

test('uninstall keeps what is not zn\'s: a foreign file keeps its folder, a look-alike program and a state file with another name stay', async (t) => {
  const m = machine(t);
  fs.mkdirSync(path.join(m.home, '.claude'), { recursive: true });
  install(m, 'claude-code');
  fs.writeFileSync(staticFile(m), '#!/bin/sh\necho mine\n'); // not an ELF with zn's text
  fs.writeFileSync(path.join(hooksDir(m), 'mine.txt'), 'x');
  fs.mkdirSync(stateDir(m), { recursive: true });
  fs.writeFileSync(path.join(stateDir(m), 'notes.json'), '{}');
  fs.writeFileSync(path.join(stateDir(m), 'config-change-xyz.json'), '[]');
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  assert.equal(fs.readFileSync(staticFile(m), 'utf8'), '#!/bin/sh\necho mine\n');
  assert.ok(fs.existsSync(path.join(hooksDir(m), 'mine.txt')));
  assert.equal(fs.existsSync(launcherOf(m, 'claude-code')), false, 'zn\'s own script still goes');
  assert.ok(fs.existsSync(path.join(stateDir(m), 'notes.json')));
  assert.ok(fs.existsSync(path.join(stateDir(m), 'config-change-xyz.json')));
});

test('uninstall keeps the static launcher while another Claude Code profile still names it', async (t) => {
  const m = machine(t);
  fs.mkdirSync(path.join(m.home, '.claude'), { recursive: true });
  install(m, 'claude-code');
  fakeStatic(m);
  const other = path.join(m.home, '.claude-work');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: staticFile(m) }] }] } }));
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  assert.match(c.out(), /static launcher kept/);
  assert.ok(fs.existsSync(staticFile(m)));
});

test('uninstall: a project settings file that zn emptied to {} goes, one with content stays', async (t) => {
  const m = machine(t);
  install(m, 'claude-code', 'project');
  const file = path.join(m.cwd, '.claude', 'settings.json');
  assert.ok(fs.existsSync(file));
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  assert.equal(fs.existsSync(file), false, 'the emptied file is gone');
  assert.ok(fs.readdirSync(path.join(m.cwd, '.claude')).every((n) => n.includes('.bak-zn-')), 'only the backup copy zn wrote is left, on purpose');

  const k = machine(t);
  install(k, 'claude-code', 'project');
  const kept = path.join(k.cwd, '.claude', 'settings.json');
  const data = JSON.parse(fs.readFileSync(kept, 'utf8'));
  data.permissions = { allow: ['Bash(ls)'] };
  fs.writeFileSync(kept, JSON.stringify(data));
  const r = io(k);
  assert.equal(await dispatch('uninstall', [], r.o), 0, r.out());
  assert.deepEqual(JSON.parse(fs.readFileSync(kept, 'utf8')), { permissions: { allow: ['Bash(ls)'] } });
});

test('OpenCode uninstall removes the empty plugins folder, and .opencode for a project, but not folders with other files', (t) => {
  const m = machine(t);
  const opts = { projectDir: m.cwd, home: m.home, env: m.env };
  install(m, 'opencode', 'project');
  getAdapter('opencode').uninstall({ ...opts, scope: 'project' });
  assert.equal(fs.existsSync(path.join(m.cwd, '.opencode')), false);

  install(m, 'opencode', 'project');
  fs.writeFileSync(path.join(m.cwd, '.opencode', 'opencode.json'), '{}');
  getAdapter('opencode').uninstall({ ...opts, scope: 'project' });
  assert.equal(fs.existsSync(path.join(m.cwd, '.opencode', 'plugins')), false, 'the empty plugins folder goes');
  assert.ok(fs.existsSync(path.join(m.cwd, '.opencode', 'opencode.json')), 'the user file and its folder stay');

  install(m, 'opencode');
  const mine = path.join(m.home, '.config', 'opencode', 'plugins', 'mine.js');
  fs.writeFileSync(mine, 'x');
  getAdapter('opencode').uninstall({ ...opts, scope: 'user' });
  assert.ok(fs.existsSync(mine), 'a foreign plugin and its folder stay');
});
