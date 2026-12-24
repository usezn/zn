'use strict';
/*
 * zn Team: the audit record of an organization policy version when the audit log cannot be written. A version that
 * lifts something is applied only with its record; one that only restricts is applied at once and recorded later.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-team-audit-order-'));
process.env.ZN_HOME = path.join(HOME, '.zn');

const { startFakeTeamServer } = require('./helpers/fake_team_server');
const { makeTeamOps } = require('../lib/team/daemon-ops');
const { syncOutcome } = require('../lib/team/sync-outcome');
const policy = require('../lib/team/policy');

const BLOCK = { rules: [{ secret: 'PROD_*', agents: ['*'], deny: true }] };
const MORE = { rules: [{ secret: 'PROD_*', agents: ['*'], deny: true }, { secret: 'STAGING_*', agents: ['*'], deny: true }] };
let cloud;

test.before(async () => { cloud = await startFakeTeamServer(); });
test.after(async () => { await cloud.close(); fs.rmSync(HOME, { recursive: true, force: true }); });
test.beforeEach(() => {
  cloud.setOrgActive(true);
  fs.rmSync(process.env.ZN_HOME, { recursive: true, force: true });
  fs.mkdirSync(process.env.ZN_HOME, { recursive: true });
});

/** One machine whose vault is saved as text, so only what was really saved survives; `log.fail` makes appends fail. */
async function joined() {
  const log = { fail: () => false, reasons: [] };
  let saved = JSON.stringify({ auditKey: 'ab'.repeat(32), secrets: {} });
  let live = JSON.parse(saved);
  const state = {
    opts: { home: process.env.ZN_HOME },
    paths: { auditFile: path.join(process.env.ZN_HOME, 'audit.jsonl') },
    loadSecrets: async () => live,
    saveSecrets: async () => { saved = JSON.stringify(live); },
    serial: (fn) => fn(),
  };
  // Like the vault's log: the records of one call are written together or not at all.
  const writeAudit = (...records) => {
    if (records.some((r) => log.fail(r))) throw new Error('disk full');
    log.reasons.push(...records.map((r) => r.reason));
  };
  const o = makeTeamOps({ state, fetchImpl: fetch, writeAudit, isClosed: () => false, confirmOutOfBand: async () => {} });
  await o.teamJoin({ join_token: cloud.createJoinToken({ maxUses: 20 }), api_base: cloud.base, agent: 'claude-code' });
  return {
    o, log, restart: () => { live = JSON.parse(saved); }, team: () => live.team,
    sync: async (body) => { if (body) cloud.publishPolicy(body); return (await o.teamSync({ upload: false })).policy; },
    denied: async (name) => (await o.effectiveList([{ name }], 'claude-code', true))[0].deny,
    count: (reason) => log.reasons.filter((x) => x === reason).length,
  };
}
const version = () => cloud.state.policyVersion;

test('a version that lifts a block is not applied without its record, and is applied and recorded later', async () => {
  const m = await joined();
  const first = (await m.sync(BLOCK)).version;
  m.log.fail = () => true;
  for (const again of [false, true]) {
    const r = await m.sync(again ? undefined : { rules: [] });
    assert.strictEqual(r.status, 'rejected');
    assert.match(r.error, /audit log could not be written/);
    assert.strictEqual(syncOutcome({ policy: r }).ok, false);
    m.restart();
    assert.strictEqual((await m.o.teamInfo()).policy.version, first);
    assert.strictEqual(await m.denied('PROD_KEY'), true, 'the block stays');
    assert.strictEqual(policy.readCache().version || policy.state({}).version, first, 'the readable copy stays');
  }
  m.log.fail = () => false;
  const r = await m.sync();
  assert.deepStrictEqual([r.status, r.version, r.lifted], ['updated', version(), 1]);
  assert.strictEqual(await m.denied('PROD_KEY'), false);
  assert.strictEqual(m.count('org_policy_v' + version()), 1);
  assert.strictEqual(m.count('org_policy_lifted:v' + first + '-v' + version() + ':n1'), 1);
});

test('the version record alone is not enough: the record of what was lifted is needed too', async () => {
  const m = await joined();
  const first = (await m.sync(BLOCK)).version;
  m.log.fail = (r) => /^org_policy_lifted/.test(r.reason);
  assert.strictEqual((await m.sync({ rules: [] })).status, 'rejected');
  assert.strictEqual((await m.o.teamInfo()).policy.version, first);
  assert.strictEqual(await m.denied('PROD_KEY'), true);
  assert.strictEqual(m.count('org_policy_v' + version()), 0, 'no record of a version that was not applied');
  m.log.fail = () => false;
  assert.strictEqual((await m.sync()).status, 'updated');
  assert.strictEqual(m.count('org_policy_v' + version()), 1, 'recorded once');
});

test('a version that only restricts is applied at once and its record is written by a later sync, also after a restart', async () => {
  const m = await joined();
  await m.sync(BLOCK);
  m.log.fail = () => true;
  const r = await m.sync(MORE);
  assert.deepStrictEqual([r.status, r.unrecorded], ['updated', true]);
  assert.match(syncOutcome({ policy: r }).problems.join(), /audit record could not be written yet/);
  assert.strictEqual(await m.denied('STAGING_KEY'), true);
  m.restart();
  assert.deepStrictEqual(m.team().unrecorded, [version()]);
  assert.strictEqual(m.team().last_sync.ok, false, 'zn team status can show the problem');
  assert.strictEqual((await m.sync()).unrecorded, true, 'the server answers "not modified" and the record is still missing');
  m.log.fail = () => false;
  const done = await m.sync();
  assert.deepStrictEqual(done, { status: 'current', version: version() });
  assert.strictEqual(m.count('org_policy_v' + version()), 1);
  assert.strictEqual(m.team().unrecorded, undefined);
  await m.sync();
  assert.strictEqual(m.count('org_policy_v' + version()), 1, 'recorded once');
});

test('two restricting versions in a row without a log are both recorded, in order', async () => {
  const m = await joined();
  m.log.fail = () => true;
  const a = (await m.sync(BLOCK)).version;
  const b = (await m.sync(MORE)).version;
  m.log.fail = () => false;
  await m.sync();
  assert.deepStrictEqual(m.log.reasons.filter((x) => /^org_policy_v/.test(x)), ['org_policy_v' + a, 'org_policy_v' + b]);
});

test('a held policy that does not verify blocks everything and is replaced only with a record', async () => {
  const m = await joined();
  await m.sync(BLOCK);
  const env = m.team().policy.envelope;
  const field = Object.keys(env).find((k) => /^sig/.test(k));
  env[field] = 'A'.repeat(String(env[field]).length);
  m.team().policy.etag = null;
  assert.strictEqual(await m.denied('OTHER_KEY'), true, 'strict mode');
  m.log.fail = () => true;
  assert.strictEqual((await m.sync(MORE)).status, 'rejected');
  assert.strictEqual(await m.denied('OTHER_KEY'), true, 'still strict');
  m.log.fail = () => false;
  assert.strictEqual((await m.sync()).status, 'updated');
  assert.strictEqual(await m.denied('OTHER_KEY'), false);
});
