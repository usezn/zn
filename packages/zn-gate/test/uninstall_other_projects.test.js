'use strict';

// zn-gate uninstall and the projects where `zn hooks install --project` was run: they are recorded, uninstall cleans
// the recorded ones besides the current folder, and what cannot be cleaned is named. Temporary folders only.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../lib/project-registry');
const { dispatch } = require('../lib/broker/cli');
const { tempDir } = require('./helpers/tmp');

function machine(t) {
  const home = tempDir(t, 'zn-uop-home-');
  const cwd = tempDir(t, 'zn-uop-cwd-');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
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

const ropts = (m) => ({ home: m.home, env: m.env });
const settingsOf = (dir) => path.join(dir, '.claude', 'settings.json');

async function hooksIn(m, dir, action, agent = 'claude-code') {
  const c = io(m, { cwd: dir });
  const rc = await dispatch('hooks', [action, agent, '--project', '--no-mcp'], c.o);
  assert.equal(rc, 0, c.out());
}

test('hooks install --project records the project once, with a private file', async (t) => {
  const m = machine(t);
  await hooksIn(m, m.cwd, 'install');
  await hooksIn(m, m.cwd, 'install');
  assert.deepEqual(registry.list(ropts(m)), [{ dir: m.cwd, agent: 'claude-code' }]);
  const file = registry.registryFile(ropts(m));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp')), []);
});

test('a user install records nothing; hooks uninstall --project forgets the project', async (t) => {
  const m = machine(t);
  const c = io(m);
  assert.equal(await dispatch('hooks', ['install', 'claude-code', '--no-mcp'], c.o), 0, c.out());
  assert.deepEqual(registry.list(ropts(m)), []);
  await hooksIn(m, m.cwd, 'install');
  const other = tempDir(t, 'zn-uop-other-');
  await hooksIn(m, other, 'install');
  assert.equal(registry.list(ropts(m)).length, 2);
  await hooksIn(m, other, 'uninstall');
  assert.deepEqual(registry.list(ropts(m)), [{ dir: m.cwd, agent: 'claude-code' }]);
});

test('an unreadable or damaged list is empty, and entries that are not valid are ignored', (t) => {
  const m = machine(t);
  const file = registry.registryFile(ropts(m));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(registry.list(ropts(m)), []);
  fs.writeFileSync(file, JSON.stringify({ version: 1, projects: [{ dir: 'relative', agent: 'codex' }, { dir: m.cwd, agent: 'Bad Agent' }, { dir: m.cwd, agent: 'codex' }, { dir: m.cwd, agent: 'codex' }, 7] }));
  assert.deepEqual(registry.list(ropts(m)), [{ dir: m.cwd, agent: 'codex' }]);
});

test('uninstall cleans two recorded projects besides the current one, and leaves foreign content', async (t) => {
  const m = machine(t);
  const a = tempDir(t, 'zn-uop-a-');
  const b = tempDir(t, 'zn-uop-b-');
  for (const d of [m.cwd, a, b]) await hooksIn(m, d, 'install');
  // Foreign content next to zn's hooks in project a.
  const data = JSON.parse(fs.readFileSync(settingsOf(a), 'utf8'));
  data.theirKey = { keep: true };
  data.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo their-hook' }] });
  fs.writeFileSync(settingsOf(a), JSON.stringify(data, null, 2));
  for (const d of [a, b]) assert.ok(fs.readFileSync(settingsOf(d), 'utf8').includes('hook claude-code'), 'zn hooks are installed in ' + d);
  const c = io(m);
  assert.equal(await dispatch('uninstall', ['--dry-run'], c.o), 0, c.out());
  assert.ok(c.out().includes(a) && c.out().includes(b), 'the plan names the other projects: ' + c.out());
  assert.ok(fs.readFileSync(settingsOf(b), 'utf8').includes('hook claude-code'), 'a dry run changes nothing');
  const c2 = io(m);
  assert.equal(await dispatch('uninstall', [], c2.o), 0, c2.out());
  for (const d of [m.cwd, a, b]) {
    const text = fs.existsSync(settingsOf(d)) ? fs.readFileSync(settingsOf(d), 'utf8') : '{}';
    assert.equal(text.includes('hook claude-code'), false, 'no zn hook left in ' + d + ': ' + text);
  }
  const left = JSON.parse(fs.readFileSync(settingsOf(a), 'utf8'));
  assert.deepEqual(left.theirKey, { keep: true });
  assert.ok(JSON.stringify(left.hooks).includes('their-hook'), 'their hook is kept');
  assert.deepEqual(registry.list(ropts(m)), []);
});

test('a recorded project that was deleted is listed as could not clean, and the rest is still cleaned', async (t) => {
  const m = machine(t);
  const a = tempDir(t, 'zn-uop-a-');
  const gone = tempDir(t, 'zn-uop-gone-');
  for (const d of [m.cwd, a, gone]) await hooksIn(m, d, 'install');
  fs.rmSync(gone, { recursive: true, force: true });
  const dry = io(m);
  assert.equal(await dispatch('uninstall', ['--dry-run'], dry.o), 0, dry.out());
  assert.ok(dry.out().includes('could not clean: ' + gone), dry.out());
  assert.ok(dry.out().includes('zn hooks uninstall claude-code --project'), dry.out());
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  assert.ok(c.out().includes('could not clean: ' + gone), c.out());
  assert.equal(fs.readFileSync(settingsOf(a), 'utf8').includes('hook claude-code'), false, 'the other project is cleaned');
});

test('a project that cannot be written is listed, does not stop the others, and exits 1', async (t) => {
  if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) return t.skip('needs POSIX permissions and a non-root user');
  const m = machine(t);
  const locked = tempDir(t, 'zn-uop-locked-');
  const ok = tempDir(t, 'zn-uop-ok-');
  for (const d of [m.cwd, locked, ok]) await hooksIn(m, d, 'install');
  fs.chmodSync(path.join(locked, '.claude'), 0o500);
  try {
    const c = io(m);
    assert.equal(await dispatch('uninstall', [], c.o), 1, c.out());
    assert.ok(c.out().includes('could not clean: ' + locked), c.out());
    assert.equal(fs.readFileSync(settingsOf(ok), 'utf8').includes('hook claude-code'), false);
    assert.ok(registry.list(ropts(m)).some((e) => e.dir === locked), 'the project that was not cleaned stays recorded');
  } finally {
    fs.chmodSync(path.join(locked, '.claude'), 0o700);
  }
});

test('the closing text warns about installs made before projects were recorded, before the last step', async (t) => {
  const m = machine(t);
  await hooksIn(m, m.cwd, 'install');
  const c = io(m);
  assert.equal(await dispatch('uninstall', [], c.o), 0, c.out());
  const text = c.out();
  const warn = text.indexOf('before zn recorded them');
  const last = text.indexOf('Last step, to remove the program itself');
  assert.ok(warn > 0 && last > warn, text);
  assert.ok(text.includes('zn hooks uninstall <agent> --project'), text);
  assert.ok(text.includes('.claude/settings.json'), text);
});
