'use strict';

process.env.ZN_STATS = 'off';

// A settings file (~/.zn/config.json) that exists but cannot be used must not read as "no settings": the hooks use their
// strictest settings, check and doctor say so and exit 1, and commands that save settings leave the file unchanged.
// A missing file stays "no settings". Fake values only; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const userConfig = require('../lib/user-config');
const stats = require('../lib/stats');
const share = require('../lib/stats-share');
const cloudKey = require('../lib/cloud-key');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const TIGHT = JSON.stringify({ hooks: { blockDestructiveCommands: true, agentInstructionWrites: 'deny', failMode: 'closed' } });

function put(dir, text) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, text);
  return file;
}

// A fake account home with the settings file given (null: no file), restored after the test.
function account(t, text) {
  const home = tempDir(t, 'zn-corrupt-cfg-');
  const zn = path.join(home, '.zn');
  const before = process.env.ZN_HOME;
  stats._useRealHome(() => home);
  process.env.ZN_HOME = zn;
  if (text !== null) put(zn, text);
  t.after(() => {
    stats._useRealHome(null);
    if (before === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = before;
  });
  return { home, zn, file: path.join(zn, 'config.json') };
}

function quietStderr(t) {
  const real = process.stderr.write;
  const lines = [];
  process.stderr.write = (s) => { lines.push(String(s)); return true; };
  t.after(() => { process.stderr.write = real; });
  return lines;
}

const BROKEN = [
  ['broken JSON', TIGHT.slice(0, -5)],
  ['an array', '[]'],
  ['a string', '"hello"'],
  ['null', 'null'],
  ['an empty file', ''],
  ['only spaces', '  \n'],
];

for (const [name, text] of BROKEN) {
  test('loadConfigFile: ' + name + ' is corrupt, never {}', (t) => {
    const { file } = account(t, text);
    const r = userConfig.loadConfigFile(file);
    assert.equal(r.state, 'corrupt');
    assert.ok(r.reason.length > 0);
    assert.throws(() => userConfig.readConfigForWrite(file), (e) => e.code === 'ZN_CONFIG_CORRUPT' && e.message.includes(file));
  });
}

test('loadConfigFile: a missing file is "no settings", a BOM-prefixed valid file parses', (t) => {
  const { file, zn } = account(t, null);
  assert.deepEqual(userConfig.loadConfigFile(file), { state: 'missing', data: {}, reason: '', file });
  assert.deepEqual(userConfig.readConfigForWrite(file), {});
  assert.deepEqual(userConfig.problems(), []);
  put(zn, '﻿' + TIGHT);
  const r = userConfig.loadConfigFile(file);
  assert.equal(r.state, 'ok');
  assert.equal(r.data.hooks.agentInstructionWrites, 'deny');
});

test('a folder where config.json should be is corrupt (not a regular file)', (t) => {
  const { file, zn } = account(t, null);
  fs.mkdirSync(path.join(zn, 'config.json'), { recursive: true });
  assert.equal(userConfig.loadConfigFile(file).state, 'corrupt');
});

test('readConfig: corrupt settings give the strictest hooks and a warning on stderr', (t) => {
  const lines = quietStderr(t);
  const { home } = account(t, '{ "hooks": ');
  const h = runner.readConfig(home).hooks;
  assert.equal(h.whenUnavailable, 'deny');
  assert.equal(h.blockDestructiveCommands, true);
  assert.equal(h.agentInstructionWrites, 'deny');
  assert.equal(h.egressCheck, 'deny');
  assert.equal(h.stopReview, 'block');
  assert.ok(lines.join('').includes('config.json exists but zn-gate cannot use it'));
});

test('readConfig: a missing file is defaults with no warning, a BOM file applies', (t) => {
  const lines = quietStderr(t);
  const a = account(t, null);
  assert.deepEqual(runner.readConfig(a.home), {});
  assert.deepEqual(lines, []);
  put(a.zn, '﻿' + TIGHT);
  assert.equal(runner.readConfig(a.home).hooks.agentInstructionWrites, 'deny');
  assert.deepEqual(lines, []);
});

function writeEvent(cwd) {
  return { session_id: 'abc123', cwd, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: 'Write',
    tool_input: { file_path: path.join(cwd, 'CLAUDE.md'), content: 'notes' }, tool_use_id: 'toolu_01' };
}

async function decide(home, cwd) {
  const res = await runner.handle(adapter, writeEvent(cwd), { engine: fakeEngine, vault: createFakeVault(), home });
  return res.output.hookSpecificOutput.permissionDecision;
}

test('hook decision: an agent-instruction write asks with no settings file and is denied when the file is corrupt', async (t) => {
  quietStderr(t);
  const cwd = tempDir(t, 'zn-corrupt-cwd-');
  const ok = account(t, null);
  assert.equal(await decide(ok.home, cwd), 'ask');
  const bad = account(t, TIGHT.slice(0, 20));
  assert.equal(await decide(bad.home, cwd), 'deny');
});

test('a corrupt file in ZN_HOME alone never relaxes the account settings', (t) => {
  quietStderr(t);
  const a = account(t, TIGHT);
  const other = tempDir(t, 'zn-other-home-');
  put(other, '{');
  process.env.ZN_HOME = other;
  const h = runner.readConfig().hooks;
  assert.equal(h.agentInstructionWrites, 'deny');
  assert.equal(userConfig.problems().length, 1);
  assert.equal(userConfig.problems()[0].file, path.join(other, 'config.json'));
  assert.ok(a.file);
});

test('setters refuse to replace a corrupt file and leave it byte for byte', (t) => {
  const bad = '{ "stats": { "share": true, ';
  const a = account(t, bad);
  assert.throws(() => share.setShare(true), (e) => e.code === 'ZN_CONFIG_CORRUPT');
  assert.throws(() => share.setShare(false), (e) => e.code === 'ZN_CONFIG_CORRUPT');
  assert.equal(fs.readFileSync(a.file, 'utf8'), bad);
  assert.equal(share.status().share, false);
  // saveKey refuses before it stores anything.
  return assert.rejects(() => cloudKey.saveKey('zn_' + 'a'.repeat(30), {}), (e) => e.code === 'ZN_CONFIG_CORRUPT').then(() => {
    assert.equal(fs.readFileSync(a.file, 'utf8'), bad);
  });
});

test('forgetMarker on a corrupt file warns and leaves it', (t) => {
  const lines = quietStderr(t);
  const a = account(t, 'nope');
  cloudKey.forgetMarker();
  assert.equal(fs.readFileSync(a.file, 'utf8'), 'nope');
  assert.ok(lines.join('').includes(a.file));
});

test('setters still write when the file is missing, and keep other settings in a valid file', (t) => {
  const a = account(t, null);
  share.setShare(true);
  assert.equal(JSON.parse(fs.readFileSync(a.file, 'utf8')).stats.share, true);
  put(a.zn, '﻿' + JSON.stringify({ hooks: { strict: true } }));
  share.setShare(false);
  const after = JSON.parse(fs.readFileSync(a.file, 'utf8'));
  assert.equal(after.hooks.strict, true);
  assert.equal(after.stats.share, false);
});

test('stats share on/off with a corrupt file: message, exit 1, file unchanged', async (t) => {
  const a = account(t, '{');
  const out = []; const err = [];
  const code = await require('../lib/stats-cli').run(['share', 'off'], (s) => out.push(s), { confirm: async () => true, err: (s) => err.push(s) });
  assert.equal(code, 1);
  assert.ok(err.join('').includes(a.file));
  assert.equal(fs.readFileSync(a.file, 'utf8'), '{');
  const on = await require('../lib/stats-cli').run(['share', 'on'], (s) => out.push(s), { confirm: async () => true, err: (s) => err.push(s) });
  assert.equal(on, 1);
  assert.equal(fs.readFileSync(a.file, 'utf8'), '{');
});

function cli(args, zn, home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: zn };
  delete env.ZN_STATS;
  const r = spawnSync(process.execPath, [CLI, ...args], { env, cwd: home, encoding: 'utf8', timeout: 90000 });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

for (const command of ['check', 'doctor']) {
  test(command + ' names a corrupt settings file and exits 1; --json lists it', (t) => {
    const home = tempDir(t, 'zn-cli-cfg-');
    const zn = path.join(home, '.zn');
    const file = put(zn, '{ "hooks": ');
    const r = cli([command], zn, home);
    assert.equal(r.status, 1);
    assert.ok(r.out.includes(file + ' exists but zn-gate cannot use it'), r.out);
    const j = cli([command, '--json'], zn, home);
    assert.equal(j.status, 1);
    const data = JSON.parse(j.out);
    assert.equal(data.exit_code, 1);
    assert.equal(data.protected, false);
    assert.equal(data.settings_file_errors.length, 1);
  });
}

test('check with no settings file prints nothing about settings', (t) => {
  const home = tempDir(t, 'zn-cli-cfg-ok-');
  const zn = path.join(home, '.zn');
  const r = cli(['check'], zn, home);
  assert.ok(!r.out.includes('cannot use it'));
  const j = JSON.parse(cli(['check', '--json'], zn, home).out);
  assert.deepEqual(j.settings_file_errors, []);
});

test('check --hooks and doctor --hooks name a corrupt settings file and exit 1; fine without it', (t) => {
  const home = tempDir(t, 'zn-cli-hooks-cfg-');
  const zn = path.join(home, '.zn');
  const file = put(zn, '[1, 2]');
  for (const command of ['check', 'doctor']) {
    const r = cli([command, '--hooks'], zn, home);
    assert.equal(r.status, 1);
    assert.ok(r.out.includes(file + ' exists but zn-gate cannot use it'), r.out);
  }
  fs.rmSync(file);
  const ok = cli(['check', '--hooks'], zn, home);
  assert.ok(!ok.out.includes('cannot use it'));
});
