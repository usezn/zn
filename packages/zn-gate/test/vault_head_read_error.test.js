'use strict';
/*
 * A transient IO error on the audit log (EIO, EMFILE...) is a read error, not tampering:
 * no permanent tamper mark is stored and nothing is appended past an unchecked head.
 * A last line that is not a record any more, a log replaced by a directory and a
 * permission change on the log are still tamper findings. Writes are refused in every case,
 * and a refused write leaves the vault as it was.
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

/* next opens the log for reading with O_RDONLY|O_NONBLOCK (safe-write.openRegularRead); older code used 'r'. */
const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
function isReadOpen(flags) { return flags === 'r' || flags === READ_FLAGS; }

/* Make opening the log for reading fail with `code` while fn runs. */
async function withOpenError(file, code, fn) {
  const realOpen = fs.openSync;
  fs.openSync = function patched(p, flags, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) {
      const e = new Error(code + ': simulated, open'); e.code = code; throw e;
    }
    return realOpen.call(this, p, flags, ...rest);
  };
  try { return await fn(); } finally { fs.openSync = realOpen; }
}

test('checkHead: a transient IO error is a read error, a garbage last line is a finding', (t) => {
  const dir = tempDir(t, 'znhd-');
  const file = path.join(dir, 'audit.jsonl');
  const key = crypto.randomBytes(32);
  const a = audit.append({ mode: 'env', decision: 'allow' }, { file, key });
  const head = { seq: a.seq, mac: a.mac };
  assert.strictEqual(audit.checkHead(file, head).ok, true);

  const realOpen = fs.openSync;
  fs.openSync = function patched(p, flags, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) {
      const e = new Error('EIO: i/o error, open'); e.code = 'EIO'; throw e;
    }
    return realOpen.call(this, p, flags, ...rest);
  };
  let r;
  try { r = audit.checkHead(file, head); } finally { fs.openSync = realOpen; }
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.readError, true);
  assert.strictEqual(r.error.code, 'EIO');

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
  // Read first: readFileSync goes through fs.openSync on Node 18.
  const before = fs.readFileSync(file, 'utf8');
  const realOpen = fs.openSync;
  fs.openSync = function patched(p, flags, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) {
      const e = new Error('EIO: i/o error, open'); e.code = 'EIO'; throw e;
    }
    return realOpen.call(this, p, flags, ...rest);
  };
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

test('checkHead: a log that is not a regular file or lost its permissions is a finding', (t) => {
  const dir = tempDir(t, 'znhd-');
  const file = path.join(dir, 'audit.jsonl');
  const key = crypto.randomBytes(32);
  const a = audit.append({ mode: 'env', decision: 'allow' }, { file, key });
  const head = { seq: a.seq, mac: a.mac };
  for (const code of ['EACCES', 'EPERM', 'EISDIR', 'ENXIO', 'ENOTREG']) {
    const realOpen = fs.openSync;
    fs.openSync = function patched(p, flags, ...rest) {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) { const e = new Error(code); e.code = code; throw e; }
      return realOpen.call(this, p, flags, ...rest);
    };
    let r;
    try { r = audit.checkHead(file, head); } finally { fs.openSync = realOpen; }
    assert.strictEqual(r.ok, false, code);
    assert.notStrictEqual(r.readError, true, code);
    // The reader reports a pipe, a socket or a folder at the log path as EISDIR (lib/vault/audit.js notLog).
    const shown = code === 'ENXIO' || code === 'ENOTREG' ? 'EISDIR' : code;
    assert.match(r.reason, new RegExp('cannot be read \\(' + shown + '\\)'));
  }
  // A real directory at the log path.
  fs.renameSync(file, file + '.saved');
  fs.mkdirSync(file);
  const d = audit.checkHead(file, head);
  assert.strictEqual(d.ok, false);
  assert.notStrictEqual(d.readError, true);
});

test('daemon: a log replaced by a directory is tampering, and the write is refused', async (t) => {
  const { c, file } = await start(t);
  const saved = file + '.saved';
  fs.renameSync(file, saved);
  fs.mkdirSync(file);
  let err = null;
  try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { err = e; }
  assert.ok(err, 'the write must be refused');
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
  assert.ok(!(await c.listSecrets()).some((s) => s.name === 'K2'), 'the refused secret is not kept');
  // Putting the log back does not clear the mark: only `zn vault verify --acknowledge` does.
  fs.rmdirSync(file);
  fs.renameSync(saved, file);
  const again = await c.auditVerify();
  assert.strictEqual(again.tampered, true, JSON.stringify(again));
});

test('daemon: a permission error on the log is tampering, and the write is refused', async (t) => {
  const { c, file } = await start(t);
  const before = fs.readFileSync(file, 'utf8');
  let err = null;
  await withOpenError(file, 'EACCES', async () => {
    try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { err = e; }
  });
  assert.ok(err, 'the write must be refused');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  const v = await c.auditVerify();
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
  assert.match(v.error, /EACCES/);
});

test('daemon: a transient IO error during the full chain check refuses the append (tail readable)', async (t) => {
  const { c, file } = await start(t);
  const before = fs.readFileSync(file, 'utf8');
  // lastRecord reads at a position; the full check (forEachLine) reads sequentially (position null).
  const realOpen = fs.openSync;
  const realRead = fs.readSync;
  const fds = new Set();
  fs.openSync = function patched(p, flags, ...rest) {
    const fd = realOpen.call(this, p, flags, ...rest);
    if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) fds.add(fd);
    return fd;
  };
  fs.readSync = function patched(fd, buf, off, len, pos, ...rest) {
    if (fds.has(fd) && (pos === null || pos === undefined)) { const e = new Error('EIO: i/o error, read'); e.code = 'EIO'; throw e; }
    return realRead.call(this, fd, buf, off, len, pos, ...rest);
  };
  let err = null;
  try {
    assert.strictEqual(audit.checkHead(file, null).ok, true);
    try { await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { err = e; }
  } finally { fs.openSync = realOpen; fs.readSync = realRead; }
  assert.ok(err, 'the write must be refused');
  assert.match(String(err.message), /not a sign that it was changed/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is appended past an unchecked chain');
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.notStrictEqual(v.tampered, true);
  assert.ok(!(await c.listSecrets()).some((s) => s.name === 'K2'));
});

test('daemon: a refused write leaves the vault as it was; each saved change has its own record', async (t) => {
  const { c, file } = await start(t);
  const original = 'value-' + crypto.randomBytes(8).toString('hex');
  await c.setSecret('K1', original, { mode: 'env' });
  await withOpenError(file, 'EIO', async () => {
    await assert.rejects(c.setSecret('K1', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }), /not a sign that it was changed/);
    await assert.rejects(c.setSecret('KNEW', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }), /not a sign that it was changed/);
    await assert.rejects(c.removeSecret('K1'), /not a sign that it was changed/);
    await assert.rejects(c.updateSecretMeta('K1', { allowCommands: ['curl'] }), /not a sign that it was changed/);
  });
  // The log can be read again: another change goes through.
  await c.setSecret('K3', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  const names = (await c.listSecrets()).map((s) => s.name).sort();
  assert.deepStrictEqual(names, ['K1', 'K3']);
  const k1 = (await c.listSecrets()).find((s) => s.name === 'K1');
  assert.deepStrictEqual(k1.allowCommands, []);
  assert.strictEqual(await c.sameSecretValue('K1', original), true, 'the refused value is not kept');
  const rd = await c.auditRead({});
  assert.strictEqual(rd.ok, true, JSON.stringify(rd));
  const sets = rd.events.filter((e) => e.mode === 'set' || e.mode === 'remove').map((e) => e.secret + ':' + e.mode + ':' + e.reason);
  assert.deepStrictEqual(sets, ['K1:set:created', 'K1:set:updated', 'K3:set:created']);
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, true, JSON.stringify(v));
});

test('daemon: a transient read error at startup keeps the vault locked until the log can be read', async (t) => {
  process.env.ZN_HOME = tempDir(t, 'znvt-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const opts = { identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true };
  const first = await daemon.serve(opts);
  const c1 = clientMod.createClient({});
  await c1.setSecret('K1', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  c1.close();
  await first.close();
  const file = store.paths().auditFile;
  const before = fs.readFileSync(file, 'utf8');

  // Two starts while the log cannot be read: both refused, nothing written, no mark.
  await withOpenError(file, 'EIO', async () => {
    for (let i = 0; i < 2; i += 1) {
      await assert.rejects(daemon.serve(opts), (e) => /cannot be read/.test(e.message) && /not a sign that it was changed/.test(e.message) && /stays locked/.test(e.message));
    }
  });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is appended past an unchecked head');

  // The log can be read again: the vault starts, without a tamper mark, and writes work.
  const srv = await daemon.serve(opts);
  const c = clientMod.createClient({});
  t.after(async () => { c.close(); await srv.close(); });
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.notStrictEqual(v.tampered, true);
  await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  assert.strictEqual((await c.auditVerify()).ok, true);
});

test('daemon: a start refused for a transient read error writes nothing and keeps no secret in memory', async (t) => {
  process.env.ZN_HOME = tempDir(t, 'znvt-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const opts = { identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true };
  const first = await daemon.serve(opts);
  const c1 = clientMod.createClient({});
  await c1.setSecret('K1', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  c1.close();
  await first.close();
  const file = store.paths().auditFile;
  const secretsFile = store.paths().secretsFile;
  const logBefore = fs.readFileSync(file);
  const vaultBefore = fs.readFileSync(secretsFile);

  let closed = null;
  const refused = Object.assign({}, opts, {
    _afterShutdown: ({ state, sessionKey }) => { closed = { secrets: state.secrets, identity: state.identity, projects: state.projects.size, keyZero: sessionKey.every((b) => b === 0) }; },
  });
  await withOpenError(file, 'EIO', async () => {
    await assert.rejects(daemon.serve(refused), /stays locked/);
  });
  assert.ok(closed, 'the refused start shut the daemon down');
  assert.strictEqual(closed.secrets, null, 'no decrypted secret stays in the closed daemon');
  assert.strictEqual(closed.identity, null);
  assert.strictEqual(closed.projects, 0);
  assert.strictEqual(closed.keyZero, true, 'the session key is wiped');
  assert.ok(fs.readFileSync(secretsFile).equals(vaultBefore), 'secrets.age is not rewritten');
  assert.ok(fs.readFileSync(file).equals(logBefore), 'the audit log is unchanged');
});

test('daemon: a garbage last line still stores the tamper mark', async (t) => {
  const { c, file } = await start(t);
  fs.appendFileSync(file, '{"not json\n');
  const before = fs.readFileSync(file, 'utf8');
  await assert.rejects(c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }), /Nothing was written past it/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is appended');
  assert.ok(!(await c.listSecrets()).some((s) => s.name === 'K2'), 'the refused secret is not kept');
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
});

/* The last record is changed but is still a valid record, or the last line is gone: the head
 * check fails, the mark is stored and the write is refused with nothing appended. */
const HEAD_CHANGES = [
  ['a different MAC', (lines) => { const r = JSON.parse(lines[lines.length - 1]); r.mac = (r.mac[0] === 'a' ? 'b' : 'a') + r.mac.slice(1); lines[lines.length - 1] = JSON.stringify(r); return lines; }],
  ['a different seq', (lines) => { const r = JSON.parse(lines[lines.length - 1]); r.seq += 1; lines[lines.length - 1] = JSON.stringify(r); return lines; }],
  ['the last line removed', (lines) => lines.slice(0, -1)],
];

for (const [name, change] of HEAD_CHANGES) {
  test('daemon: a last record with ' + name + ' refuses the write, appends nothing and stores the mark', async (t) => {
    const { c, file } = await start(t);
    await c.setSecret('K9', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
    const good = fs.readFileSync(file, 'utf8');
    const lines = good.split('\n').filter(Boolean);
    assert.ok(lines.length >= 2);
    fs.writeFileSync(file, change(lines).join('\n') + '\n');
    const before = fs.readFileSync(file);
    const original = 'value-' + crypto.randomBytes(8).toString('hex');
    await assert.rejects(c.setSecret('K9', original, { mode: 'env' }), /Nothing was written past it/);
    assert.ok(fs.readFileSync(file).equals(before), 'the audit file is byte-identical');
    // While the mark stands, an audited read is refused too and appends nothing.
    await assert.rejects(c.sameSecretValue('K9', original), /Nothing was written past it/);
    assert.ok(fs.readFileSync(file).equals(before), 'still byte-identical after the refused read');
    const v = await c.auditVerify();
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.tampered, true, JSON.stringify(v));
    // Put the log back and accept it on purpose: the refused write left the secret unchanged.
    fs.writeFileSync(file, good);
    assert.strictEqual((await c.auditAcknowledge()).cleared, true);
    assert.strictEqual(await c.sameSecretValue('K9', original), false, 'the secret is unchanged');
  });
}

test('isReadError: only transient file system read codes are read errors', () => {
  for (const code of ['EIO', 'EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY']) {
    const e = new Error(code); e.code = code;
    assert.strictEqual(audit.isReadError(e), true, code);
  }
  for (const code of ['EACCES', 'EPERM', 'EISDIR', 'ENXIO', 'ENOTREG', 'ENOTDIR']) {
    const e = new Error(code); e.code = code;
    assert.strictEqual(audit.isReadError(e), false, code);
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
      if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && isReadOpen(flags)) throw make();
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
    await assert.rejects(c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }), /Nothing was written past it/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is appended');
    assert.ok(!(await c.listSecrets()).some((s) => s.name === 'K2'), 'the refused secret is not kept');
    const v = await c.auditVerify();
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.tampered, true, JSON.stringify(v));
  });
}

/*
 * Errors raised while the WHOLE chain is read (the last record stays readable): only a transient
 * IO error is a read error. A permission error or content that does not parse is a tamper finding:
 * the append is refused with the tamper text and the mark is stored and kept across restarts.
 */
const CHAIN_ERRORS = [
  ['EACCES', () => { const e = new Error('EACCES: permission denied, read'); e.code = 'EACCES'; return e; }],
  ['a content error', () => new SyntaxError('Unexpected token } in JSON')],
];

/* Sequential reads of the log (the full chain check; lastRecord reads at a position) throw
 * make(), from the open number `fromOpen` on (1 = every full check). The stat signature changes
 * on each call so the cached chain result is never reused. Returns a restore function. */
function failChainReads(file, make, fromOpen) {
  const realOpen = fs.openSync;
  const realRead = fs.readSync;
  const realStat = fs.statSync;
  const opened = new Map();
  let opens = 0;
  let seqOpens = 0;
  const seen = new Set();
  let bump = 0;
  const isLog = (p) => typeof p === 'string' && path.resolve(p) === path.resolve(file);
  fs.openSync = function patched(p, flags, ...rest) {
    const fd = realOpen.call(this, p, flags, ...rest);
    if (isLog(p) && isReadOpen(flags)) { opens += 1; opened.set(fd, opens); }
    return fd;
  };
  fs.readSync = function patched(fd, buf, off, len, pos, ...rest) {
    if (opened.has(fd) && (pos === null || pos === undefined)) {
      const n = opened.get(fd);
      if (!seen.has(n)) { seen.add(n); seqOpens += 1; }
      if (seqOpens >= fromOpen) throw make();
    }
    return realRead.call(this, fd, buf, off, len, pos, ...rest);
  };
  fs.statSync = function patched(p, ...rest) {
    const st = realStat.call(this, p, ...rest);
    if (!isLog(p) || !st) return st;
    bump += 1;
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { mtimeMs: st.mtimeMs + bump });
  };
  return () => { fs.openSync = realOpen; fs.readSync = realRead; fs.statSync = realStat; };
}

async function freshVault(t) {
  process.env.ZN_HOME = tempDir(t, 'znvt-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const opts = { identity, ttlMs: 60000, idleMs: 60000, confirm: async () => true };
  const first = await daemon.serve(opts);
  const c1 = clientMod.createClient({});
  await c1.setSecret('K1', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
  return { opts, first, c1, file: store.paths().auditFile, secretsFile: store.paths().secretsFile };
}

for (const [name, make] of CHAIN_ERRORS) {
  test('daemon: ' + name + ' during the full chain check is tampering: the append is refused and the mark kept', async (t) => {
    const { opts, first, c1, file } = await freshVault(t);
    const before = fs.readFileSync(file, 'utf8');
    const restore = failChainReads(file, make, 1);
    let err = null;
    try {
      assert.strictEqual(audit.checkHead(file, null).ok, true);
      try { await c1.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } catch (e) { err = e; }
    } finally { restore(); }
    assert.ok(err, 'the write must be refused');
    assert.doesNotMatch(String(err.message), /not a sign that it was changed/);
    assert.match(String(err.message), /changed behind the vault/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is appended past an unchecked chain');
    assert.ok(!(await c1.listSecrets()).some((s) => s.name === 'K2'), 'the refused secret is not kept');
    const v = await c1.auditVerify();
    assert.strictEqual(v.tampered, true, JSON.stringify(v));
    assert.match(v.error, /cannot be read/);
    c1.close();
    await first.close();
    // The mark was saved: a new start still reports it.
    const srv = await daemon.serve(opts);
    const c = clientMod.createClient({});
    t.after(async () => { c.close(); await srv.close(); });
    const again = await c.auditVerify();
    assert.strictEqual(again.tampered, true, JSON.stringify(again));
    assert.match(again.error, /cannot be read/);
  });

  test('daemon: ' + name + ' during the unlock chain check keeps the vault locked as tampering, mark saved', async (t) => {
    const { opts, first, c1, file, secretsFile } = await freshVault(t);
    c1.close();
    await first.close();
    const logBefore = fs.readFileSync(file);
    const vaultBefore = fs.readFileSync(secretsFile);
    // The start's own check (first full read) passes; the check before the unlock record fails.
    const restore = failChainReads(file, make, 2);
    let err = null;
    try { await daemon.serve(opts); } catch (e) { err = e; } finally { restore(); }
    assert.ok(err, 'the start must be refused');
    assert.match(String(err.message), /stays locked/);
    assert.match(String(err.message), /keeps a warning/);
    assert.doesNotMatch(String(err.message), /not a sign that it was changed/);
    assert.ok(!fs.readFileSync(secretsFile).equals(vaultBefore), 'the tamper mark is saved in secrets.age');
    assert.ok(fs.readFileSync(file).length >= logBefore.length);
    // The next start reports the mark.
    const srv = await daemon.serve(opts);
    const c = clientMod.createClient({});
    t.after(async () => { c.close(); await srv.close(); });
    const v = await c.auditVerify();
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.tampered, true, JSON.stringify(v));
    assert.match(v.error, /cannot be read/);
  });
}

test('daemon: a transient IO error during the unlock chain check is a read error: no mark, nothing written', async (t) => {
  const { opts, first, c1, file, secretsFile } = await freshVault(t);
  c1.close();
  await first.close();
  const logBefore = fs.readFileSync(file);
  const vaultBefore = fs.readFileSync(secretsFile);
  const restore = failChainReads(file, () => { const e = new Error('EIO: i/o error, read'); e.code = 'EIO'; return e; }, 2);
  let err = null;
  try { await daemon.serve(opts); } catch (e) { err = e; } finally { restore(); }
  assert.ok(err, 'the start must be refused');
  assert.match(String(err.message), /not a sign that it was changed/);
  assert.match(String(err.message), /stays locked/);
  assert.ok(fs.readFileSync(secretsFile).equals(vaultBefore), 'secrets.age is not rewritten');
  assert.ok(fs.readFileSync(file).equals(logBefore), 'the audit log is unchanged');
  const srv = await daemon.serve(opts);
  const c = clientMod.createClient({});
  t.after(async () => { c.close(); await srv.close(); });
  const v = await c.auditVerify();
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.notStrictEqual(v.tampered, true);
});

test('daemon: a permission error while verifying the log is tampering, not a read error', async (t) => {
  const { first, c1, file } = await freshVault(t);
  t.after(async () => { c1.close(); await first.close(); });
  const restore = failChainReads(file, () => { const e = new Error('EACCES: permission denied, read'); e.code = 'EACCES'; return e; }, 1);
  let v;
  try { v = await c1.auditVerify(); } finally { restore(); }
  assert.notStrictEqual(v.readError, true, JSON.stringify(v));
  assert.strictEqual(v.tampered, true, JSON.stringify(v));
  assert.strictEqual((await c1.auditVerify()).tampered, true, 'the mark is kept');
});

test('checkHead: a named pipe at the log path is a finding (not a transient read error)', { skip: process.platform === 'win32' && 'named pipes in the file system are POSIX only' }, (t) => {
  const { spawnSync } = require('child_process');
  const dir = tempDir(t, 'znhd-');
  const file = path.join(dir, 'audit.jsonl');
  const key = crypto.randomBytes(32);
  const a = audit.append({ mode: 'env', decision: 'allow' }, { file, key });
  const head = { seq: a.seq, mac: a.mac };
  fs.renameSync(file, file + '.saved');
  if (spawnSync('mkfifo', [file]).status !== 0) return t.skip('mkfifo is not available');
  const r = audit.checkHead(file, head);
  assert.strictEqual(r.ok, false);
  assert.notStrictEqual(r.readError, true);
  assert.match(r.reason, /cannot be read \(EISDIR\)/);
  assert.throws(() => audit.append({ mode: 'env', decision: 'allow' }, { file, key }), (e) => e.code === 'EISDIR');
});

test('append: a failing open for writing refuses the write; a pipe is reported as not a log', (t) => {
  const dir = tempDir(t, 'znhd-');
  const file = path.join(dir, 'audit.jsonl');
  const key = crypto.randomBytes(32);
  audit.append({ mode: 'env', decision: 'allow' }, { file, key });
  const before = fs.readFileSync(file, 'utf8');
  for (const [code, expected] of [['ENXIO', 'EISDIR'], ['EIO', 'EIO'], ['EACCES', 'EACCES']]) {
    const realOpen = fs.openSync;
    fs.openSync = function patched(p, flags, ...rest) {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(file) && !isReadOpen(flags)) { const e = new Error(code); e.code = code; throw e; }
      return realOpen.call(this, p, flags, ...rest);
    };
    try {
      assert.throws(() => audit.append({ mode: 'env', decision: 'allow' }, { file, key }), (e) => e.code === expected, code);
    } finally { fs.openSync = realOpen; }
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing is written when the open fails (' + code + ')');
  }
});

test('daemon: a record changed in the middle (tail and checkpoint intact) refuses each mutation and is still reported', async (t) => {
  const mutations = [
    ['set existing', (c) => c.setSecret('K1', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' })],
    ['set new', (c) => c.setSecret('KNEW', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' })],
    ['remove', (c) => c.removeSecret('K2')],
    ['update meta', (c) => c.updateSecretMeta('K1', { allowCommands: ['curl'] })],
  ];
  for (const [label, mutate] of mutations) {
    const { c, file } = await start(t);
    const original = 'value-' + crypto.randomBytes(8).toString('hex');
    await c.setSecret('K1', original, { mode: 'env' });
    await c.setSecret('K2', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
    await c.setSecret('K3', 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' });
    const good = fs.readFileSync(file, 'utf8');
    const lines = good.split('\n').filter(Boolean);
    assert.ok(lines.length >= 4, 'need a middle record');
    const mid = Math.floor(lines.length / 2);
    const rec = JSON.parse(lines[mid]);
    rec.decision = rec.decision === 'allow' ? 'deny' : 'allow';
    lines[mid] = JSON.stringify(rec);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const before = fs.readFileSync(file, 'utf8');
    // The tail is untouched: the head check alone passes.
    assert.strictEqual(audit.checkHead(file, null).ok, true);

    await assert.rejects(mutate(c), /Nothing was written past it/, label);

    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, label + ': no record is appended');
    const list = await c.listSecrets();
    assert.deepStrictEqual(list.map((s) => s.name).sort(), ['K1', 'K2', 'K3'], label);
    assert.deepStrictEqual(list.find((s) => s.name === 'K1').allowCommands, [], label);
    // While the mark stands, an audited read is refused too and appends nothing.
    await assert.rejects(c.sameSecretValue('K1', original), /Nothing was written past it/, label);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, label + ': still no record after the refused read');
    const v = await c.auditVerify();
    assert.strictEqual(v.tampered, true, label + ' ' + JSON.stringify(v));
    assert.strictEqual(v.ok, false);
    // Put the log back and accept it on purpose: the refused mutation left the secret unchanged.
    fs.writeFileSync(file, good);
    assert.strictEqual((await c.auditAcknowledge()).cleared, true, label);
    assert.strictEqual(await c.sameSecretValue('K1', original), true, label + ': the secret is unchanged');
  }
});

/*
 * A request refused because its audit record could not be written changes nothing: not in the
 * running daemon, and so not in the vault that a flush or the shutdown saves. The failures are
 * injected into the vault's own audit module, not into a function Node uses inside.
 */
function failHeadCheck() {
  const real = audit.checkHead;
  audit.checkHead = () => {
    const e = new Error('EIO: i/o error, read'); e.code = 'EIO';
    return { ok: false, readError: true, found: null, reason: 'the last record of the log cannot be read', error: e };
  };
  return () => { audit.checkHead = real; };
}

/* A daemon whose periodic flush the test runs by hand. */
async function startWithFlush(t) {
  process.env.ZN_HOME = tempDir(t, 'znvt-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const realSetInterval = global.setInterval;
  let flush = null;
  global.setInterval = (fn, ms, ...rest) => {
    if (ms === 60000) flush = fn;
    return realSetInterval(fn, ms, ...rest);
  };
  let srv;
  try {
    srv = await daemon.serve({ identity, ttlMs: 120000, idleMs: 120000, teamSyncMs: 0, confirm: async () => true });
  } finally { global.setInterval = realSetInterval; }
  assert.ok(flush, 'the periodic flush was found');
  const c = clientMod.createClient({});
  t.after(async () => { c.close(); await srv.close(); });
  const { secretsFile, auditFile } = store.paths();
  const vault = () => store.readEncrypted(secretsFile, identity);
  // The flush saves through the write queue; a later queued write (mapToken) lets it finish first.
  const flushNow = async () => { flush(); await c.mapToken('flush-wait', 'EMAIL', 'user@example.com'); };
  return { c, srv, identity, vault, flushNow, secretsFile, file: auditFile };
}

const RESOLVES = [
  ['for the secrets broker', { mode: 'proxy', allowHosts: ['api.example.com'] }, { purpose: 'http', host: 'api.example.com', placements: ['header'] }, 'http'],
  ['for a hook', { mode: 'env' }, { destination: 'write_ignored' }, 'write_ignored'],
];

for (const [name, meta, request, reason] of RESOLVES) {
  test('daemon: a resolve ' + name + ' refused by a read error leaves no trace in the vault, flushed or shut down', async (t) => {
    const { c, srv, vault, flushNow, file } = await startWithFlush(t);
    const value = 'value-' + crypto.randomBytes(8).toString('hex');
    await c.setSecret('K1', value, meta);
    await flushNow();
    const before = await vault();
    assert.strictEqual(before.secrets.K1.lastUsed, null);
    const logBefore = fs.readFileSync(file);

    let restore = failHeadCheck();
    try {
      await assert.rejects(c.resolve('p1', '__ZN_K1__', request), /not a sign that it was changed/);
    } finally { restore(); }
    await flushNow();
    assert.deepStrictEqual(await vault(), before, 'the flush saves the vault as it was');
    assert.ok(fs.readFileSync(file).equals(logBefore));

    // Once the log can be read the same request works and leaves its use and its record.
    assert.strictEqual(await c.resolve('p1', '__ZN_K1__', request), value);
    await flushNow();
    const after = await vault();
    assert.match(after.secrets.K1.lastUsed, /^\d{4}-\d\d-\d\dT/);
    const records = (await c.auditRead({})).events.filter((e) => e.secret === 'K1' && e.mode === 'resolve');
    assert.deepStrictEqual(records.map((e) => e.decision + ':' + e.reason), ['allow:' + reason]);

    // Refused again, and shut down while the log still cannot be read: nothing of that request is saved.
    restore = failHeadCheck();
    try {
      await assert.rejects(c.resolve('p1', '__ZN_K1__', request), /not a sign that it was changed/);
      await srv.close();
    } finally { restore(); }
    assert.deepStrictEqual(await vault(), after, 'the shutdown saves the vault as it was');
  });
}

test('daemon: a masking call refused by a read error is refused again until its record can be written', async (t) => {
  const { c } = await startWithFlush(t);
  const claim = { agent: 'claude-code', tool: 'Read' };
  const restore = failHeadCheck();
  try {
    await assert.rejects(c.maskInfo('p1', claim), /not a sign that it was changed/);
    await assert.rejects(c.maskInfo('p1', claim), /not a sign that it was changed/);
    await assert.rejects(c.maskSpans('p1', ['some text to look into'], claim), /not a sign that it was changed/);
  } finally { restore(); }
  await c.maskInfo('p1', claim);
  await c.maskInfo('p1', claim);
  const records = (await c.auditRead({})).events.filter((e) => e.reason === 'mask_text');
  assert.strictEqual(records.length, 1);
});

test('daemon: a start that cannot record the adopted tail adopts nothing, and the next start records it', async (t) => {
  process.env.ZN_HOME = tempDir(t, 'znvt-');
  const created = await keychain.initIdentity({ passphrase: 'correct horse battery staple', workFactor: 10 });
  const identity = created.identity || created;
  const opts = { identity, ttlMs: 60000, idleMs: 60000, teamSyncMs: 0, confirm: async () => true };
  const { secretsFile, auditFile } = store.paths();
  const write = async (name) => {
    const srv = await daemon.serve(opts);
    const c = clientMod.createClient({});
    try { await c.setSecret(name, 'value-' + crypto.randomBytes(8).toString('hex'), { mode: 'env' }); } finally { c.close(); await srv.close(); }
  };
  // The log goes on past an older copy of the vault, as after an unclean shutdown.
  await write('K1');
  const oldVault = fs.readFileSync(secretsFile);
  await write('K2');
  fs.writeFileSync(secretsFile, oldVault);
  const logBefore = fs.readFileSync(auditFile);

  const realAppend = audit.append;
  audit.append = (event, o) => {
    if (String(event.reason).startsWith('audit_tail_adopted')) { const e = new Error('ENOSPC: no space left on device, write'); e.code = 'ENOSPC'; throw e; }
    return realAppend(event, o);
  };
  try {
    await assert.rejects(daemon.serve(opts), (e) => /cannot be written \(ENOSPC\)/.test(e.message) && /stays locked/.test(e.message));
  } finally { audit.append = realAppend; }
  assert.ok(fs.readFileSync(secretsFile).equals(oldVault), 'the checkpoint is not moved without its record');
  assert.ok(fs.readFileSync(auditFile).equals(logBefore), 'the audit log is unchanged');

  const srv = await daemon.serve(opts);
  const c = clientMod.createClient({});
  t.after(async () => { c.close(); await srv.close(); });
  const read = await c.auditRead({});
  assert.strictEqual(read.ok, true, JSON.stringify(read));
  assert.strictEqual(read.events.filter((e) => String(e.reason).startsWith('audit_tail_adopted')).length, 1);
});
