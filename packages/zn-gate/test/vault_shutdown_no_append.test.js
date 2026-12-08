'use strict';
/*
 * The shutdown record follows the same rule as every other audit write: nothing is appended past a
 * log that failed a check (a record changed in the middle with the tail intact, a log that cannot be
 * read, or a log that already carries a tamper mark). The mark is saved and the daemon exits cleanly.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tempDir } = require('./helpers/tmp');

process.env.ZN_KEYCHAIN_BACKEND = 'passphrase';
const keychain = require('../lib/vault/keychain');
const daemon = require('../lib/vault/daemon');
const clientMod = require('../lib/vault/client');
const store = require('../lib/vault/store');

const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
function isReadOpen(flags) { return flags === 'r' || flags === READ_FLAGS; }

async function freshVault(t) {
  process.env.ZN_HOME = tempDir(t, 'znvs-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const opts = { identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true };
  const first = await daemon.serve(opts);
  const c1 = clientMod.createClient({});
  for (const n of ['K1', 'K2', 'K3']) {
    await c1.setSecret(n, 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  }
  const p = store.paths();
  return { opts, first, c1, file: p.auditFile, secretsFile: p.secretsFile };
}

/* Change one field of a middle record; the last record and the vault checkpoint stay as they were. */
function alterMiddleRecord(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length >= 3, 'the log needs a middle record');
  const i = Math.floor(lines.length / 2);
  assert.ok(i > 0 && i < lines.length - 1);
  const rec = JSON.parse(lines[i]);
  rec.decision = rec.decision === 'deny' ? 'allow' : 'deny';
  lines[i] = JSON.stringify(rec);
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

test('shutdown: a record changed in the middle (tail and checkpoint intact) appends nothing and keeps the mark', async (t) => {
  const { opts, first, c1, file, secretsFile } = await freshVault(t);
  c1.close();
  alterMiddleRecord(file);
  const altered = fs.readFileSync(file);
  const vaultBefore = fs.readFileSync(secretsFile);
  await first.close(); // the shutdown record must be refused
  assert.ok(fs.readFileSync(file).equals(altered), 'no record is appended at shutdown');
  assert.ok(!fs.readFileSync(secretsFile).equals(vaultBefore), 'the tamper mark is saved in secrets.age');
  // The mark survives a restart, and the next shutdown appends nothing either.
  const srv = await daemon.serve(opts);
  const c = clientMod.createClient({});
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
  c.close();
  const afterStart = fs.readFileSync(file);
  await srv.close();
  assert.ok(fs.readFileSync(file).equals(afterStart), 'a marked log gets no shutdown record at the next stop');
});

test('shutdown: a log that already carries the mark gets no shutdown record', async (t) => {
  const { first, c1, file } = await freshVault(t);
  alterMiddleRecord(file);
  const v = await c1.auditVerify(); // stores the mark while the daemon runs
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
  c1.close();
  const altered = fs.readFileSync(file);
  await first.close();
  assert.ok(fs.readFileSync(file).equals(altered), 'no record is appended at shutdown');
});

test('shutdown: a read error on the log appends nothing and stores no mark', async (t) => {
  const { opts, first, c1, file } = await freshVault(t);
  c1.close();
  const before = fs.readFileSync(file);
  const realOpen = fs.openSync;
  fs.openSync = function patched(p, flags, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) {
      const e = new Error('EIO: simulated, open'); e.code = 'EIO'; throw e;
    }
    return realOpen.call(this, p, flags, ...rest);
  };
  try { await first.close(); } finally { fs.openSync = realOpen; }
  assert.ok(fs.readFileSync(file).equals(before), 'no record is appended past an unchecked log');
  const srv = await daemon.serve(opts);
  const c = clientMod.createClient({});
  t.after(async () => { c.close(); await srv.close(); });
  const v = await c.auditVerify();
  assert.notStrictEqual(v.tampered, true, JSON.stringify(v));
});
