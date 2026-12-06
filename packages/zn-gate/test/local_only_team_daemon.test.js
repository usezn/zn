'use strict';
/*
 * ZN_LOCAL_ONLY and the Team vault daemon. The switch is read by each process from its own environment, and a
 * daemon keeps the environment it was started with. A vault unlocked with the switch set therefore sends nothing,
 * and a vault already running when the switch is set later keeps its old setting until it is locked and unlocked.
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

const confirm = async () => true;
let cloud = null;
let identity = null;

const startVault = async () => {
  const srv = await daemon.serve({ identity, ttlMs: 600000, idleMs: 600000, confirm, teamSyncMs: 0 });
  return { srv, vault: createClient({}) };
};
const stopVault = async (v) => { v.vault.close(); await v.srv.close(); };
const syncRequests = () => cloud.requests.filter((q) => q.path !== undefined).length;

test.before(async () => {
  identity = (await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 })).identity;
  cloud = await startFakeTeamServer();
});

test.after(async () => {
  delete process.env.ZN_LOCAL_ONLY;
  if (cloud) await cloud.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

test('a vault unlocked with ZN_LOCAL_ONLY set makes no Team request, and one unlocked without it syncs', async () => {
  // Enrol first, with the switch off (a join is itself a cloud call).
  let v = await startVault();
  cloud.publishPolicy({ rules: [] });
  await v.vault.teamJoin({ join_token: cloud.createJoinToken({ maxUses: 5 }), api_base: cloud.base, agent: 'claude-code' });
  const afterJoin = syncRequests();
  await v.vault.teamSync({});
  assert.ok(syncRequests() > afterJoin, 'a daemon started without the switch syncs');
  await stopVault(v);

  // Lock and unlock again with the switch set: the new daemon sends nothing.
  process.env.ZN_LOCAL_ONLY = '1';
  v = await startVault();
  const before = syncRequests();
  try {
    await v.vault.teamSync({}).catch(() => {});
    assert.strictEqual(syncRequests(), before, 'no request while the switch is set at unlock');
  } finally {
    await stopVault(v);
  }
});
