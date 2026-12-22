'use strict';

/* The audit records of one change are written together: all of them, or none. */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const audit = require('../lib/vault/audit');
const { makeTeamOps } = require('../lib/team/daemon-ops');

const key = crypto.randomBytes(32);
const EVENTS = ['team_left', 'team_revocation_dropped', 'team_revocation_pending'].map((reason) => ({ mode: 'remove', decision: 'error', reason }));

function newLog(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-group-append-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'audit.jsonl');
  audit.append({ mode: 'unlock', decision: 'allow' }, { file, key });
  return file;
}

/* The disk fills up after `room` more bytes: the first write is cut short, the next one fails. */
async function withFullDisk(room, fn) {
  const real = fs.writeSync;
  let left = room;
  fs.writeSync = function patched(fd, data, offset, length, ...rest) {
    if (left <= 0) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    const n = Math.min(left, length);
    left -= n;
    return real(fd, data, offset, n, ...rest);
  };
  try { return await fn(); } finally { fs.writeSync = real; }
}

test('a group of records is chained in order after the last one', (t) => {
  const file = newLog(t);
  const last = audit.append(EVENTS, { file, key });
  assert.strictEqual(last.seq, 4);
  assert.deepStrictEqual(audit.lastRecord(file), last);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines.slice(1).map((r) => r.reason), EVENTS.map((e) => e.reason));
  assert.strictEqual(audit.verify({ file, key }).ok, true);
});

test('a write that fails part way leaves the log as it was, wherever it stops', async (t) => {
  const file = newLog(t);
  const before = fs.readFileSync(file, 'utf8');
  const probe = path.join(path.dirname(file), 'probe.jsonl');
  fs.copyFileSync(file, probe);
  audit.append(EVENTS, { file: probe, key });
  const total = fs.statSync(probe).size - before.length;
  for (const room of [0, 1, Math.floor(total / 3) + 5, Math.floor(total / 2), total - 1]) {
    await withFullDisk(room, () => assert.throws(() => audit.append(EVENTS, { file, key }), { code: 'ENOSPC' }));
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'with room for ' + room + ' bytes');
  }
  audit.append(EVENTS, { file, key });
  const v = audit.verify({ file, key });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(audit.lastRecord(file).seq, 4);
});

test('leaving an organization on a full disk writes no record at all; leaving again writes each one once', async (t) => {
  const file = newLog(t);
  const before = fs.readFileSync(file, 'utf8');
  const old = process.env.ZN_HOME;
  process.env.ZN_HOME = path.dirname(file);
  t.after(() => { if (old === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = old; });
  const now = new Date().toISOString();
  const pending = (i) => ({
    org: 'org_old', org_name: null, install_id: 'old-' + i, api_base: 'https://api.example.com', install_token: 'fake-token-' + i,
    since: now, tries: 1, next_try_at: new Date(Date.now() + 86400000).toISOString(),
  });
  const secrets = {
    auditKey: key.toString('hex'), secrets: {},
    team: { org: 'org_a', org_name: null, install_id: 'install-a', install_token: 'fake-token-a', api_base: 'https://api.example.com' },
    pendingRevocations: Array.from({ length: 8 }, (_, i) => pending(i)),
  };
  const start = structuredClone(secrets);
  let saves = 0;
  const o = makeTeamOps({
    state: {
      opts: { home: process.env.ZN_HOME }, paths: { auditFile: file },
      loadSecrets: async () => secrets, saveSecrets: async () => { saves += 1; }, serial: (fn) => fn(),
    },
    fetchImpl: async () => { throw new Error('offline'); },
    writeAudit: (...events) => audit.append(events, { file, key }),
    confirmOutOfBand: async () => {},
  });

  await withFullDisk(400, () => assert.rejects(o.teamLeave(), { code: 'ENOSPC' }));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.deepStrictEqual(secrets, start);
  assert.strictEqual(saves, 0);

  const out = await o.teamLeave();
  assert.strictEqual(out.left, 'org_a');
  assert.strictEqual(secrets.team, undefined);
  const reasons = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l).reason);
  assert.deepStrictEqual(reasons, EVENTS.map((e) => e.reason));
  assert.strictEqual(audit.verify({ file, key }).ok, true);
});
