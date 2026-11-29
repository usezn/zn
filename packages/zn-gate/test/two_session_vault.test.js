'use strict';

// Two terminal sessions on one vault: concurrent secret writes lose nothing and leave a valid vault, and a vault whose
// daemon is killed with SIGKILL opens again with an intact audit chain. The daemon is the real detached process
// (lib/vault/daemon.js --serve), started by this test with a passphrase on a throwaway ZN_HOME; SIGKILL goes only to
// the PID this test started. Fake values only.
//
// ZN_TWO_SESSION_ITERS  secrets per session (default 15)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tempDir } = require('./helpers/tmp');

process.env.ZN_STATS = 'off';
process.env.ZN_KEYCHAIN_BACKEND = 'passphrase';

const DAEMON = path.join(__dirname, '..', 'lib', 'vault', 'daemon.js');
const SETTER = path.join(__dirname, 'helpers', 'two_session_vault_setter.js');
const ITERS = Number(process.env.ZN_TWO_SESSION_ITERS) || 15;
const LIMIT_MS = process.env.ZN_TWO_SESSION_ITERS ? 120000 : 10000;
const PASS = 'throwaway passphrase for tests only';

function missingPrerequisite() {
  if (!fs.existsSync(DAEMON)) return 'the vault daemon (lib/vault/daemon.js) is not in this package';
  try { require.resolve('age-encryption'); } catch (_) { return 'the age-encryption dependency is not installed (run npm install in packages/zn-gate)'; }
  if (process.platform === 'win32') return 'SIGKILL of a detached daemon is not testable on Windows';
  return false;
}
const skip = missingPrerequisite();

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
async function until(fn, ms) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
}
function runSetter(tag) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SETTER, tag, String(ITERS)], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

async function vault(t) {
  process.env.ZN_HOME = tempDir(t, 'zn-two-vault-');
  // Loaded after ZN_HOME and the backend are set, as the other vault tests do.
  const daemon = require('../lib/vault/daemon');
  const clientMod = require('../lib/vault/client');
  const store = require('../lib/vault/store');
  const v = { pids: [], c: null, store };
  v.unlock = async () => {
    const res = await daemon.unlock({ passphrase: PASS, backend: 'passphrase', workFactor: 10, ttlMs: 60000, idleMs: 60000 });
    v.pids.push(res.pid);
    v.c = clientMod.createClient({});
    return res.pid;
  };
  v.audit = () => fs.readFileSync(store.paths().auditFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t.after(async () => {
    try { if (v.c) v.c.close(); } catch (_) { /* closed */ }
    for (const pid of v.pids) { if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch (_) { /* gone */ } } }
  });
  return v;
}

test('two sessions setting secrets at once lose no write and leave a valid vault', { skip, timeout: LIMIT_MS }, async (t) => {
  const v = await vault(t);
  await v.unlock();
  const [a, b] = await Promise.all([runSetter('A'), runSetter('B')]);
  for (const r of [a, b]) assert.equal(r.code, 0, r.err);
  const ra = JSON.parse(a.out);
  const rb = JSON.parse(b.out);
  assert.deepEqual([ra.failed, rb.failed], [[], []], 'every set is acknowledged');
  assert.equal(ra.acked.length + rb.acked.length, 2 * ITERS);

  const listed = await v.c.listSecrets({});
  const names = (Array.isArray(listed) ? listed : listed.secrets).map((x) => (x && (x.name || x.key)) || String(x));
  for (const name of ra.acked.concat(rb.acked)) assert.ok(names.includes(name), 'lost write: ' + name);
  assert.ok(names.includes('SHARED_K'));
  for (const [tag, r] of [['A', ra], ['B', rb]]) {
    for (let i = 0; i < r.acked.length; i++) assert.equal(await v.c.sameSecretValue(tag + '_K' + i, 'FAKE-' + tag + '-' + i + '-value'), true, tag + i);
  }
  // The shared name holds one of the values written to it, whole.
  const candidates = [];
  for (const tag of ['A', 'B']) for (let i = 0; i < ITERS; i++) candidates.push('FAKE-' + tag + '-' + i + '-shared');
  let hits = 0;
  for (const c of candidates) if (await v.c.sameSecretValue('SHARED_K', c) === true) hits++;
  assert.equal(hits, 1);
  const verdict = await v.c.auditVerify();
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
});

test('kill -9 of the vault daemon, then a restart: the vault opens, acknowledged writes are there and the audit chain verifies', { skip, timeout: LIMIT_MS }, async (t) => {
  const v = await vault(t);
  const pid = await v.unlock();
  const acked = [];
  for (let i = 0; i < Math.min(ITERS, 10); i++) {
    await v.c.setSecret('KILL_K' + i, 'FAKE-kill-' + i, { mode: 'env' });
    acked.push('KILL_K' + i);
  }
  v.c.close();
  process.kill(pid, 'SIGKILL'); // the daemon this test started, by PID
  assert.ok(await until(() => !alive(pid), 3000), 'the daemon died');

  const second = await v.unlock();
  assert.notEqual(second, pid);
  const listed = await v.c.listSecrets({});
  const names = (Array.isArray(listed) ? listed : listed.secrets).map((x) => (x && (x.name || x.key)) || String(x));
  for (const name of acked) assert.ok(names.includes(name), 'lost after restart: ' + name);
  for (let i = 0; i < acked.length; i++) assert.equal(await v.c.sameSecretValue('KILL_K' + i, 'FAKE-kill-' + i), true);
  const verdict = await v.c.auditVerify();
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  const recs = v.audit();
  recs.forEach((r, i) => { if (i > 0) assert.equal(r.seq, recs[i - 1].seq + 1, 'audit sequence has a gap at ' + i); });
  // A second restart after a clean lock keeps it valid.
  await v.c.lock();
  assert.ok(await until(() => !alive(second), 3000));
  await v.unlock();
  assert.equal((await v.c.auditVerify()).ok, true);
});
