'use strict';

process.env.ZN_STATS = 'off';

// Auto-allow refuses when the agent's settings define loader or shell startup variables. Static checks only: nothing here runs a
// command; the settings files and the call are fictitious.

const nodeTest = require('node:test');
const ON_WINDOWS = process.platform === 'win32';
const test = (name, fn) => nodeTest(name, { skip: ON_WINDOWS && 'auto-allow is not supported on Windows (no /bin or /usr/bin)' }, fn);
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const autoAllow = require('../lib/hooks/auto-allow');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
const CAT = fs.existsSync('/usr/bin/cat') ? '/usr/bin/cat' : '/bin/cat';

function setup(t) {
  const home = tempDir(t, 'zn-startupenv-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  fs.writeFileSync(path.join(home, '.zn', 'config.json'), JSON.stringify({ hooks: { autoAllow: true } }));
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'README.md'), 'hello\n');
  const prevHome = process.env.ZN_HOME;
  const prevConfig = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  process.env.ZN_HOME = path.join(home, '.zn');
  t.after(() => {
    if (prevHome === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = prevHome;
    if (prevConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevConfig;
  });
  return { home, cwd, files: {
    user: path.join(home, '.claude', 'settings.json'),
    project: path.join(cwd, '.claude', 'settings.json'),
    local: path.join(cwd, '.claude', 'settings.local.json'),
  } };
}

const call = (cwd) => ({ session_id: 'sess-1', cwd, permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: CAT + ' README.md', description: 'x' } });
const answer = async (s) => (await runner.handle(adapter, call(s.cwd), { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home: s.home })).output;
const refusal = (s) => autoAllow.startupEnvRefusal(s.cwd, s.home);

const NAMES = [
  'PATH', 'Path',
  'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'BASH_ENV', 'ENV', 'PROMPT_COMMAND', 'SHELLOPTS',
  'BASHOPTS', 'PS4', 'IFS', 'NODE_OPTIONS', 'PYTHONSTARTUP', 'PERL5OPT', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_GLOBAL',
  'GIT_EXEC_PATH', 'GIT_PAGER', 'PAGER', 'LESSOPEN', 'ld_preload', 'BASH_FUNC_x%%',
];
const VALUES = { LD_PRELOAD: '/opt/example/libdemo.so' };

for (const where of ['user', 'project', 'local']) {
  for (const name of NAMES) {
    test('settings (' + where + ') that set ' + name + ' stop the auto-allow and say why', async (t) => {
      const s = setup(t);
      fs.writeFileSync(s.files[where], JSON.stringify({ env: { EXAMPLE_FLAG: '1', [name]: VALUES[name] || 'example-value' } }));
      assert.equal(await answer(s), null);
      assert.match(refusal(s), new RegExp(name.replace(/[%]/g, '.')));
      assert.ok(refusal(s).includes('startup') || refusal(s).includes('starts'));
    });
  }
}

test('the runner decision carries the reason and no allow', async (t) => {
  const s = setup(t);
  fs.writeFileSync(s.files.project, JSON.stringify({ env: { BASH_ENV: '/opt/example/startup.sh' } }));
  const res = await runner.handle(adapter, call(s.cwd), { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', home: s.home });
  assert.equal(res.output, null);
});

test('unrelated env still auto-allows', async (t) => {
  const s = setup(t);
  for (const f of Object.values(s.files)) fs.writeFileSync(f, JSON.stringify({ env: { EXAMPLE_FLAG: '1', MY_REGION: 'example' }, permissions: { allow: [] } }));
  assert.equal(refusal(s), null);
  assert.deepEqual(await answer(s), ALLOW);
});

test('no settings files at all still auto-allows', async (t) => {
  const s = setup(t);
  assert.equal(refusal(s), null);
  assert.deepEqual(await answer(s), ALLOW);
});

for (const where of ['user', 'project', 'local']) {
  for (const [label, text] of [['broken JSON', '{"env": {'], ['empty file', ''], ['a list', '[]'], ['env as a string', '{"env": "LD_PRELOAD=/opt/example/libdemo.so"}'], ['env as null', '{"env": null}']]) {
    test('settings (' + where + ') that are ' + label + ' stop the auto-allow', async (t) => {
      const s = setup(t);
      fs.writeFileSync(s.files[where], text);
      assert.equal(await answer(s), null);
      assert.ok(refusal(s));
    });
  }
}

test('an unreadable settings path (a folder) stops the auto-allow', async (t) => {
  const s = setup(t);
  fs.mkdirSync(s.files.local);
  assert.equal(await answer(s), null);
  assert.match(refusal(s), /could not be read/);
});

test('a settings file in a folder above the session folder counts', async (t) => {
  const s = setup(t);
  const sub = path.join(s.cwd, 'pkg');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'README.md'), 'hi\n');
  fs.writeFileSync(s.files.project, JSON.stringify({ env: { LD_PRELOAD: '/opt/example/libdemo.so' } }));
  assert.match(autoAllow.startupEnvRefusal(sub, s.home), /LD_PRELOAD/);
});

test('the folder CLAUDE_CONFIG_DIR names counts', async (t) => {
  const s = setup(t);
  const other = path.join(s.home, 'other-config');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'settings.json'), JSON.stringify({ env: { DYLD_INSERT_LIBRARIES: '/opt/example/libdemo.dylib' } }));
  process.env.CLAUDE_CONFIG_DIR = other;
  assert.match(refusal(s), /DYLD_INSERT_LIBRARIES/);
});

// ZN_HOME outside the account home: the account's own ~/.claude/settings.json is still read (no opts.home: HOME at call time).
function outsideZnHome(t, s) {
  const data = tempDir(t, 'zn-data-');
  const znData = path.join(data, 'zn-data');
  fs.mkdirSync(znData, { recursive: true });
  fs.writeFileSync(path.join(znData, 'config.json'), JSON.stringify({ hooks: { autoAllow: true } }));
  const prev = { ZN_HOME: process.env.ZN_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.ZN_HOME = znData;
  process.env.HOME = s.home;
  process.env.USERPROFILE = s.home;
  t.after(() => {
    for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  });
}
const answerNoHome = async (s) => (await runner.handle(adapter, call(s.cwd), { engine: fakeEngine, vault: createFakeVault(), failMode: 'open' })).output;

test('ZN_HOME outside the home does not hide LD_PRELOAD in the account settings', async (t) => {
  const s = setup(t);
  outsideZnHome(t, s);
  fs.writeFileSync(s.files.user, JSON.stringify({ env: { LD_PRELOAD: '/opt/example/libdemo.so' } }));
  assert.equal(await answerNoHome(s), null);
});

test('ZN_HOME outside the home and opts.home set: the account settings still count', async (t) => {
  const s = setup(t);
  outsideZnHome(t, s);
  fs.writeFileSync(s.files.user, JSON.stringify({ env: { BASH_ENV: '/opt/example/startup.sh' } }));
  assert.equal(await answer(s), null);
});

test('ZN_HOME outside the home and CLAUDE_CONFIG_DIR: the named folder still counts', async (t) => {
  const s = setup(t);
  outsideZnHome(t, s);
  const other = path.join(s.home, 'other-config');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'settings.json'), JSON.stringify({ env: { LD_PRELOAD: '/opt/example/libdemo.so' } }));
  process.env.CLAUDE_CONFIG_DIR = other;
  assert.equal(await answerNoHome(s), null);
});
