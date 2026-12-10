'use strict';
// A machine shared by several users: everything zn-gate creates under ~/.zn (and the agent folders it makes) must be
// closed to other users whatever the umask. These tests run with umask 0, the most permissive one.
// Modes are read back with & 0o777 on purpose: this scratch tree has the setgid bit, so a 0o700 folder reads back as 0o2700.
// Temporary folders and invented values only; no other user is needed, only mode bits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const POSIX = process.platform !== 'win32';
const lib = (m) => require(path.join('..', 'lib', m));
const mode = (p) => fs.lstatSync(p).mode & 0o777;
const noGroupOther = (p) => assert.equal(mode(p) & 0o077, 0, `${p} is open to other users (mode ${mode(p).toString(8)})`);

function walk(dir, visit) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    visit(p, fs.lstatSync(p));
    if (fs.lstatSync(p).isDirectory()) walk(p, visit);
  }
}

function withUmask0(t) {
  const old = process.umask(0);
  t.after(() => process.umask(old));
}

function freshHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-modes-'));
  const saved = { ZN_HOME: process.env.ZN_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.ZN_HOME = path.join(home, '.zn');
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}

test('evidence log, stats, auto-allow count and project list are 0600 in a 0700 folder under umask 0', { skip: !POSIX }, (t) => {
  withUmask0(t);
  const home = freshHome(t);
  const zn = process.env.ZN_HOME;
  // auto-allow goes first on purpose: it used to create the folder without a mode.
  lib('hooks/auto-allow').countAllowed('session-1', zn);
  lib('evidence').logEvidence({ phase: 'tool-call', tool_name: 'shell', verdict: 'allow', payload: 'echo hello', agent_environment: 'modes-test' });
  lib('stats').record({ layer: 'hook', type: 'allow', name: 'x', agent: 'modes-test' });
  lib('project-registry').add(home, 'claude-code');
  assert.equal(mode(zn) & 0o777, 0o700);
  for (const f of ['auto-allow.json', 'evidence.jsonl', 'stats.json', 'projects.json']) assert.equal(mode(path.join(zn, f)), 0o600, f);
  assert.ok(!fs.existsSync(path.join(zn, 'evidence.jsonl.lock')), 'the write lock is released');
  walk(zn, (p, st) => { assert.equal(mode(p) & 0o077, 0, p); });
});

test('the vault, its session key and its socket are private under umask 0', { skip: !POSIX }, async (t) => {
  withUmask0(t);
  freshHome(t);
  process.env.ZN_KEYCHAIN_BACKEND = 'passphrase';
  t.after(() => { delete process.env.ZN_KEYCHAIN_BACKEND; });
  const keychain = lib('vault/keychain');
  const daemon = lib('vault/daemon');
  const client = lib('vault/client');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const srv = await daemon.serve({ identity: created.identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true });
  const c = client.createClient({});
  try {
    await c.setSecret('MODES_TEST_KEY', 'sk-example-not-a-real-key-0000', { mode: 'proxy', allowHosts: ['example.com'] }, 'modes-test');
    await c.mapToken('/work/app', 'EMAIL', 'alice@example.org');
  } finally {
    c.close();
  }
  const zn = process.env.ZN_HOME;
  let sockets = 0;
  walk(zn, (p, st) => {
    if (st.isSocket()) sockets++;
    assert.equal(mode(p) & 0o077, 0, `${p} (mode ${mode(p).toString(8)})`);
  });
  assert.equal(sockets, 1, 'the daemon socket exists while it runs');
  await srv.close();
});

test('folders zn creates for an agent are not writable by group or others under umask 0', { skip: !POSIX }, (t) => {
  withUmask0(t);
  const home = freshHome(t);
  lib('agents/opencode').install({ home, env: process.env });
  lib('agents/claude-code').install({ home, env: process.env });
  const folders = [path.join(home, '.config', 'opencode', 'plugins'), path.join(home, '.claude'), path.join(home, '.zn', 'hooks')];
  for (const dir of folders) {
    assert.equal(mode(dir) & 0o022, 0, `${dir} can be written by other users (mode ${mode(dir).toString(8)})`);
  }
  // the hook launcher runs on every tool call: nobody else may replace it
  assert.equal(mode(path.join(home, '.zn', 'hooks', 'zn-hook-claude-code.sh')) & 0o022, 0);
  assert.equal(mode(path.join(home, '.config', 'opencode', 'plugins', 'zn-gate.js')) & 0o022, 0);
  assert.equal(mode(path.join(home, '.claude', 'settings.json')) & 0o022, 0);
});

test('check warns when the state folder or its files are open to other users, and stays silent when they are private', { skip: !POSIX }, async (t) => {
  const home = freshHome(t);
  const zn = process.env.ZN_HOME;
  fs.mkdirSync(zn, { mode: 0o700 });
  fs.chmodSync(zn, 0o700);
  fs.writeFileSync(path.join(zn, 'evidence.jsonl'), '', { mode: 0o600 });
  const { check } = lib('check');
  const quiet = await check({ home, env: process.env, live: false });
  assert.deepEqual(quiet.warnings.filter((w) => w.includes('other users')), []);
  fs.chmodSync(zn, 0o755);
  fs.chmodSync(path.join(zn, 'evidence.jsonl'), 0o644);
  const loud = await check({ home, env: process.env, live: false });
  const warned = loud.warnings.filter((w) => w.includes('other users'));
  assert.equal(warned.length, 2, warned.join('\n'));
  assert.ok(warned.some((w) => w.includes('chmod 700 ' + zn)));
  assert.ok(warned.some((w) => w.includes('chmod 600 ' + path.join(zn, 'evidence.jsonl'))));
});
