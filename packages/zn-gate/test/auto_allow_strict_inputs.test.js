'use strict';

// zn-gate stats: these tests must never count into the real ~/.zn/stats.json.
process.env.ZN_STATS = 'off';

// Experimental auto-allow of Claude Code PermissionRequest: inputs that are not exactly what Claude Code sends, and the hook's
// failure paths. Every case here must end in "ask" (no output, exit 0) or "block" (exit 2), never in an allow. Static checks only:
// nothing here runs a command; the commands are text in a fake event.

const nodeTest = require('node:test');
const ON_WINDOWS = process.platform === 'win32';
const test = (name, fn) => nodeTest(name, { skip: ON_WINDOWS && 'auto-allow is not supported on Windows (no /bin or /usr/bin)' }, fn);
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const adapter = require('../lib/agents/claude-code');
const runner = require('../lib/hooks/runner');
const autoAllow = require('../lib/hooks/auto-allow');
const stats = require('../lib/stats');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
const ON = { hooks: { autoAllow: true } };
const LS = fs.existsSync('/usr/bin/ls') ? '/usr/bin/ls' : '/bin/ls';
const CAT = fs.existsSync('/usr/bin/cat') ? '/usr/bin/cat' : '/bin/cat';
const ECHO = fs.existsSync('/usr/bin/echo') ? '/usr/bin/echo' : '/bin/echo';
const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const PRELOAD = path.join(__dirname, 'helpers', 'account_home_preload.js');

// A fictitious account home with its own .zn (config written as given: an object is JSON, a string is written as is) and a project.
function setup(t, config) {
  const home = tempDir(t, 'zn-autoallow-strict-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  const prev = { ZN_HOME: process.env.ZN_HOME, ZN_STATS: process.env.ZN_STATS, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env.ZN_STATS = 'on';
  process.env.ZN_HOME = path.join(home, '.zn');
  delete process.env.CLAUDE_CONFIG_DIR;
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  if (config !== undefined) fs.writeFileSync(path.join(home, '.zn', 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'README.md'), 'hello\n');
  return { home, cwd, counter: path.join(home, '.zn', 'auto-allow.json') };
}

const permission = (tool_input, cwd) => ({ session_id: 'sess-1', cwd, permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input });
const bash = (command, cwd, extra = {}) => permission({ command, description: 'x', ...extra }, cwd);
const counted = (file) => (fs.existsSync(file) ? Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).sessions).reduce((a, s) => a + s.n, 0) : 0);

async function answer(raw, home, extra = {}) {
  const res = await runner.handle(adapter, raw, { engine: fakeEngine, vault: createFakeVault(), failMode: 'open', ...(home ? { home } : {}), ...extra });
  return res.output;
}

// --- run_in_background: only a missing or false value is a foreground call ---

test('run_in_background: any value other than missing or false asks', async (t) => {
  const s = setup(t, ON);
  for (const v of [true, 'true', 'false', 'yes', '', 1, 0, null, {}, [], [true]]) {
    assert.equal(await answer(bash(LS, s.cwd, { run_in_background: v }), s.home), null, JSON.stringify(v));
  }
  assert.equal(counted(s.counter), 0);
  // Controls: the same call without the field, or with false, is allowed.
  assert.deepEqual(await answer(bash(LS, s.cwd), s.home), ALLOW);
  assert.deepEqual(await answer(bash(LS, s.cwd, { run_in_background: false }), s.home), ALLOW);
});

test('isSafeCall: a non-boolean run_in_background is a no', (t) => {
  const s = setup(t, ON);
  for (const v of ['true', 1, null, 'false']) {
    assert.equal(autoAllow.isSafeCall(adapter.normalize(bash(CAT + ' README.md', s.cwd, { run_in_background: v }))), false, JSON.stringify(v));
  }
  assert.equal(autoAllow.isSafeCall(adapter.normalize(bash(CAT + ' README.md', s.cwd, { run_in_background: false }))), true);
});

// --- no project folder ---

test('a request without a project folder asks: the hook never stands in its own folder', async (t) => {
  const s = setup(t, ON);
  // The hook process runs in the project, so a fallback to its own folder would find a clean, allowable project.
  const prevCwd = process.cwd();
  process.chdir(s.cwd);
  t.after(() => process.chdir(prevCwd));
  for (const cwd of [undefined, '', null, 0]) {
    assert.equal(await answer(bash(LS, cwd), s.home), null, JSON.stringify(cwd));
    assert.equal(await answer(bash(CAT + ' README.md', cwd), s.home), null, JSON.stringify(cwd));
  }
  const noKey = bash(LS, s.cwd);
  delete noKey.cwd;
  assert.equal(await answer(noKey, s.home), null);
  assert.equal(counted(s.counter), 0);
  assert.deepEqual(await answer(bash(LS, s.cwd), s.home), ALLOW, 'control: the same call with its folder is allowed');
});

test('isReadOnlyCommand: no project folder is never read-only', (t) => {
  const s = setup(t, ON);
  for (const cwd of [undefined, '', null, 0, {}]) {
    for (const c of [LS, CAT + ' README.md', ECHO + ' hi']) assert.equal(autoAllow.isReadOnlyCommand(c, cwd), false, c + ' ' + JSON.stringify(cwd));
  }
  assert.equal(autoAllow.isReadOnlyCommand(CAT + ' README.md', s.cwd), true, 'control');
});

test('startupEnvRefusal: no project folder is a refusal, a clean project is not', (t) => {
  const s = setup(t, ON);
  for (const cwd of [undefined, '', null, 0]) {
    assert.match(String(autoAllow.startupEnvRefusal(cwd, s.home)), /no project folder/, JSON.stringify(cwd));
  }
  assert.equal(autoAllow.startupEnvRefusal(s.cwd, s.home), null);
});

// --- config.json that is not a usable object ---

for (const [label, config] of [['empty', ''], ['only spaces', '  \n\t'], ['a byte order mark only', '\uFEFF'], ['binary', '\u0000\u0001\u00ff']]) {
  test('config.json ' + label + ': auto-allow stays off', async (t) => {
    const s = setup(t, config);
    assert.equal(await answer(bash(LS, s.cwd), s.home), null);
    assert.equal(fs.existsSync(s.counter), false);
  });
}

test('config.json is a folder: auto-allow stays off', async (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.home, '.zn', 'config.json'));
  assert.equal(await answer(bash(LS, s.cwd), s.home), null);
  assert.equal(fs.existsSync(s.counter), false);
});

nodeTest('config.json cannot be read: auto-allow stays off', { skip: (ON_WINDOWS || (process.getuid && process.getuid() === 0)) && 'needs POSIX permissions and a non-root user' }, async (t) => {
  const s = setup(t, ON);
  const file = path.join(s.home, '.zn', 'config.json');
  fs.chmodSync(file, 0o000);
  try {
    assert.equal(await answer(bash(LS, s.cwd), s.home), null);
    assert.equal(fs.existsSync(s.counter), false);
  } finally {
    fs.chmodSync(file, 0o600);
  }
});

// --- empty and over-long commands ---

test('an empty, blank or over-long command asks', async (t) => {
  const s = setup(t, ON);
  const commands = [
    '', ' ', '\t', '\n', ' \n ',
    ECHO + ' ' + 'a'.repeat(2001), // over 2000 characters
    ECHO + ' ' + Array(41).fill('a').join(' '), // over 40 words
    CAT + ' ' + Array(60).fill('README.md').join(' '),
  ];
  for (const command of commands) assert.equal(await answer(bash(command, s.cwd), s.home), null, JSON.stringify(command.slice(0, 40)));
  assert.equal(counted(s.counter), 0);
});

// --- no account home ---

test('no account home and no home option: the config ZN_HOME names cannot turn it on', async (t) => {
  const s = setup(t, ON);
  stats._useRealHome(() => { throw new Error('no account'); });
  t.after(() => stats._useRealHome(null));
  assert.equal(stats.userHome(), null);
  // ZN_HOME (set by setup) names a folder whose config says autoAllow true: it may only add protection, never turn this on.
  assert.equal(await answer(bash(LS, s.cwd), undefined), null);
  assert.equal(counted(s.counter), 0);
});

// --- the hook process: what Claude Code reads on stdout and from the exit status ---

// Runs the real hook with the account home moved to `home` (the preload is test-only) and the test faults given.
function runHook(s, input, env = {}) {
  const base = { ...process.env, HOME: s.home, USERPROFILE: s.home, ZN_HOME: path.join(s.home, '.zn'), ZN_STATS: 'off', ZN_TEST_ACCOUNT_HOME: s.home };
  for (const k of ['ZN_HOOK_FAIL_MODE', 'ZN_TEST_HOOK_FAULTS', 'ZN_TEST_HOOK_FAULT', 'ZN_TEST_HOOK_DEADLINE_MS', 'ZN_TEST_HOOK_HANG_MS', 'CLAUDE_CONFIG_DIR', 'ZN_HOOK_EVENT']) delete base[k];
  const started = Date.now();
  const r = spawnSync(process.execPath, ['-r', PRELOAD, RUNNER, 'claude-code'], { input, cwd: s.cwd, encoding: 'utf8', env: { ...base, ...env }, timeout: 20000 });
  return { ...r, ms: Date.now() - started };
}
const HANG = { ZN_TEST_HOOK_FAULTS: '1', ZN_TEST_HOOK_FAULT: 'hang', ZN_TEST_HOOK_HANG_MS: '30000', ZN_TEST_HOOK_DEADLINE_MS: '800' };
const noAllow = (r, label) => assert.ok(!/"behavior"\s*:\s*"allow"/.test(r.stdout), label + ': ' + r.stdout);

test('hook process (control): with auto-allow on, a read-only call prints the allow and exits 0', (t) => {
  const s = setup(t, ON);
  const r = runHook(s, JSON.stringify(bash(LS, s.cwd)));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ALLOW);
});

test('hook process: empty or unreadable stdin is blocked with exit 2, never allowed', (t) => {
  const s = setup(t, ON);
  for (const input of ['', '   ', '\n', '{', '{"hook_event_name":"PermissionRequest"', 'null', '[]', '123', '"x"']) {
    const r = runHook(s, input);
    assert.equal(r.status, 2, JSON.stringify(input) + ' ' + r.stderr);
    noAllow(r, JSON.stringify(input));
  }
});

test('hook process: a check that hangs is blocked with exit 2 before the deadline, never allowed', (t) => {
  const s = setup(t, ON);
  const r = runHook(s, JSON.stringify(bash(LS, s.cwd)), HANG);
  assert.equal(r.status, 2, r.stderr);
  noAllow(r, 'hang');
  assert.match(r.stderr, /did not finish in time/);
  assert.ok(r.ms < 10000, 'answered in ' + r.ms + ' ms');
});

test('hook process: whenUnavailable "allow" passes an unreadable or timed-out event to the person, never allows it', (t) => {
  const s = setup(t, { hooks: { autoAllow: true, whenUnavailable: 'allow' } });
  for (const input of ['', '{', 'null']) {
    const r = runHook(s, input);
    assert.equal(r.status, 0, JSON.stringify(input) + ' ' + r.stderr);
    assert.equal(r.stdout, '', JSON.stringify(input));
  }
  const r = runHook(s, JSON.stringify(bash(LS, s.cwd)), HANG);
  assert.notEqual(r.status, null, 'the hook ended on its own');
  noAllow(r, 'hang with whenUnavailable allow');
});

test('hook process: a request without a project folder asks (exit 0, no output) even from inside a clean project', (t) => {
  const s = setup(t, ON);
  const raw = bash(LS, s.cwd);
  delete raw.cwd;
  const r = runHook(s, JSON.stringify(raw));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});
