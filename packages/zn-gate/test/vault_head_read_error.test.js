'use strict';
/*
 * An IO error on the last record of the audit log is a read error, not tampering:
 * no permanent tamper mark is stored and nothing is appended past an unchecked head.
 * A last line that is not a record any more is still a tamper finding.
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
const audit = require('../lib/vault/audit');

test('checkHead: an IO error is a read error, a garbage last line is a finding', (t) => {
  const dir = tempDir(t, 'znhd-');
  const file = path.join(dir, 'audit.jsonl');
  const key = crypto.randomBytes(32);
  const a = audit.append({ mode: 'env', decision: 'allow' }, { file, key });
  const head = { seq: a.seq, mac: a.mac };
  assert.strictEqual(audit.checkHead(file, head).ok, true);

  const realOpen = fs.openSync;
  fs.openSync = function patched(p, flags, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && flags === 'r') {
      const e = new Error('EACCES: permission denied, open'); e.code = 'EACCES'; throw e;
    }
    return realOpen.call(this, p, flags, ...rest);
  };
  let r;
  try { r = audit.checkHead(file, head); } finally { fs.openSync = realOpen; }
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.readError, true);
  assert.strictEqual(r.error.code, 'EACCES');

  fs.appendFileSync(file, '{"not json\n');
  const g = audit.checkHead(file, head);
  assert.strictEqual(g.ok, false);
  assert.notStrictEqual(g.readError, true);
  assert.match(g.reason, /cannot be read/);
});

async function start(t) {
  process.env.ZN_HOME = tempDir(t, 'znvt-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const srv = await daemon.serve({ identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true });
  const c = clientMod.createClient({});
  t.after(async () => { c.close(); await srv.close(); });
  await c.setSecret('K1', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  return { srv, c, file: store.paths().auditFile };
}

test('daemon: an IO error on the last record refuses the append and stores no tamper mark', async (t) => {
  const { c, file } = await start(t);
  const realOpen = fs.openSync;
  fs.openSync = function patched(p, flags, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && flags === 'r') {
      const e = new Error('EIO: i/o error, open'); e.code = 'EIO'; throw e;
    }
    return realOpen.call(this, p, flags, ...rest);
  };
  const before = fs.readFileSync(file, 'utf8');
  let err = null;
  try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { err = e; } finally { fs.openSync = realOpen; }
  assert.ok(err, 'the write must be refused');
  assert.match(String(err.message), /cannot be read/);
  assert.match(String(err.message), /not a sign that it was changed/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is appended past an unchecked head');
  // Once the log can be read again the vault is as it was: no mark, and writes work.
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.notStrictEqual(v.tampered, true);
  await c.setSecret('K3', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  assert.notStrictEqual((await c.auditVerify()).tampered, true);
});

test('daemon: a log replaced by a directory is a read error, not tampering', async (t) => {
  const { c, file } = await start(t);
  const saved = file + '.saved';
  fs.renameSync(file, saved);
  fs.mkdirSync(file);
  let err = null;
  try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { err = e; }
  assert.ok(err, 'the write must be refused');
  assert.match(String(err.message), /cannot be read/);
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, false);
  assert.notStrictEqual(v.tampered, true, JSON.stringify(v));
  fs.rmdirSync(file);
  fs.renameSync(saved, file);
  const again = await c.auditVerify();
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  assert.notStrictEqual(again.tampered, true);
});

test('daemon: a garbage last line still stores the tamper mark', async (t) => {
  const { c, file } = await start(t);
  fs.appendFileSync(file, '{"not json\n');
  try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { /* may be refused */ }
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
});

test('isReadError: only file system read codes are read errors', () => {
  for (const code of ['EACCES', 'EPERM', 'EIO', 'EISDIR', 'EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY', 'ENXIO', 'ENOTREG']) {
    const e = new Error(code); e.code = code;
    assert.strictEqual(audit.isReadError(e), true, code);
  }
  assert.strictEqual(audit.isReadError(new SyntaxError('Unexpected token')), false);
  assert.strictEqual(audit.isReadError(new TypeError("Cannot read properties of null (reading 'seq')")), false);
  assert.strictEqual(audit.isReadError(new Error('the record does not validate')), false);
  const other = new Error('other'); other.code = 'ERR_INVALID_ARG_TYPE';
  assert.strictEqual(audit.isReadError(other), false);
  assert.strictEqual(audit.isReadError(null), false);
});

test('checkHead: an error without a read error code is a finding, not a read error', (t) => {
  const dir = tempDir(t, 'znhd-');
  const file = path.join(dir, 'audit.jsonl');
  const key = crypto.randomBytes(32);
  const a = audit.append({ mode: 'env', decision: 'allow' }, { file, key });
  const head = { seq: a.seq, mac: a.mac };
  const realOpen = fs.openSync;
  for (const make of [() => new TypeError('Cannot read properties of null'), () => new Error('the record does not validate')]) {
    fs.openSync = function patched(p, flags, ...rest) {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && flags === 'r') throw make();
      return realOpen.call(this, p, flags, ...rest);
    };
    let r;
    try { r = audit.checkHead(file, head); } finally { fs.openSync = realOpen; }
    assert.strictEqual(r.ok, false);
    assert.notStrictEqual(r.readError, true);
  }
});

const BAD_LAST_LINES = [
  ['null', 'null\n'],
  ['a number', '42\n'],
  ['a JSON object that is not a valid record', '{"v":1,"seq":"x","mac":7}\n'],
];

for (const [name, line] of BAD_LAST_LINES) {
  test('checkHead: a last line that is ' + name + ' is a finding', (t) => {
    const dir = tempDir(t, 'znhd-');
    const file = path.join(dir, 'audit.jsonl');
    const key = crypto.randomBytes(32);
    const a = audit.append({ mode: 'env', decision: 'allow' }, { file, key });
    fs.appendFileSync(file, line);
    const r = audit.checkHead(file, { seq: a.seq, mac: a.mac });
    assert.strictEqual(r.ok, false);
    assert.notStrictEqual(r.readError, true);
  });

  test('daemon: a last line that is ' + name + ' stores the tamper mark', async (t) => {
    const { c, file } = await start(t);
    fs.appendFileSync(file, line);
    const before = fs.readFileSync(file, 'utf8');
    try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { /* may be refused */ }
    const v = await c.auditVerify();
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.tampered, true, JSON.stringify(v));
    assert.ok(fs.readFileSync(file, 'utf8').startsWith(before), 'the log is not rewritten');
  });
}
