'use strict';
/*
 * ZN_LOCAL_ONLY and the Team vault daemon. The switch is read by each process from its own environment, and a
 * daemon keeps the environment it was started with. This runs a real detached daemon process: it syncs while it was
 * started without the switch, even after the switch is set in this (the CLI) process; locked and unlocked again with
 * the switch set, it sends nothing.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'zn-local-only-daemon-'));
process.env.ZN_HOME = path.join(HOME, '.zn');
process.env.ZN_KEYCHAIN_BACKEND = 'passphrase';
delete process.env.ZN_LOCAL_ONLY;

const keychain = require('../lib/vault/keychain');
const daemon = require('../lib/vault/daemon');
const { createClient } = require('../lib/vault/client');
const { startFakeTeamServer } = require('./helpers/fake_team_server');

const PASS = 'correct horse battery staple';
let cloud = null;

const requests = () => cloud.requests.length;
const sync = async () => { const c = createClient({}); try { await c.teamSync({}); } catch (_) { /* refusal is fine */ } finally { c.close(); } };

test.before(async () => { cloud = await startFakeTeamServer(); });

test.after(async () => {
  delete process.env.ZN_LOCAL_ONLY;
  try { await daemon.lock({}); } catch (_) { /* already locked */ }
  if (cloud) await cloud.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

test('a running daemon keeps the setting it started with; a restart with ZN_LOCAL_ONLY set sends nothing', async () => {
  // Enrol in this process (the join asks for a confirmation, which a detached daemon cannot show), switch off.
  const identity = (await keychain.initIdentity({ passphrase: PASS, workFactor: 10 })).identity;
  const inproc = await daemon.serve({ identity, ttlMs: 600000, idleMs: 600000, confirm: async () => true, teamSyncMs: 0 });
  const c = createClient({});
  cloud.publishPolicy({ rules: [] });
  await c.teamJoin({ join_token: cloud.createJoinToken({ maxUses: 5 }), api_base: cloud.base, agent: 'claude-code' });
  c.close();
  await inproc.close();

  // A separate daemon process, started without the switch.
  await daemon.unlock({ passphrase: PASS, ttlMs: 600000, idleMs: 600000 });
  let n = requests();
  await sync();
  assert.ok(requests() > n, 'a daemon started without the switch syncs');

  // The switch is set in this process afterwards: the running daemon does not see it (documented scope).
  process.env.ZN_LOCAL_ONLY = '1';
  n = requests();
  await sync();
  assert.ok(requests() > n, 'the running daemon keeps its old setting');

  // Lock and unlock again with the switch set: the new daemon makes no request.
  assert.strictEqual(await daemon.lock({}), true);
  await daemon.unlock({ passphrase: PASS, ttlMs: 600000, idleMs: 600000 });
  n = requests();
  await sync();
  assert.strictEqual(requests(), n, 'no request from a daemon started with the switch set');
  await daemon.lock({});
});
