'use strict';

// A writer that dies while it holds the evidence lock leaves `<log>.lock` behind. When the lock
// was written on this machine and its process is gone, the next writer breaks it at once instead
// of waiting for the 10 second stale window (a hook only waits 500 ms and would skip its record).
// A live owner, another machine and an old token keep the age rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { logEvidence, verifyEvidenceLedger, _lockInternals } = require('../lib/evidence');

const EVIDENCE_JS = path.join(__dirname, '..', 'lib', 'evidence.js');
const POSIX = process.platform !== 'win32';
const SKIP = !POSIX || (_lockInternals && !_lockInternals.hostTag()) ? 'needs a POSIX host with a known machine id' : false;

const EVENT = { agent: 'test-agent', phase: 'tool-call', tool_name: 'bash', payload: 'echo hello', verdict: 'block' };

// Takes the lock through a real write and is killed (SIGKILL) just before it appends.
const CRASHER = `
const { logEvidence } = require(process.argv[1]);
logEvidence({ agent: 'crash', phase: 'p', tool_name: 't', payload: 'x', verdict: 'allow' }, process.argv[2],
  { noStats: true, _beforeAppend: () => process.kill(process.pid, 'SIGKILL') });
`;

const WRITER = `
const { logEvidence } = require(process.argv[1]);
const rec = logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'w' + process.argv[3], verdict: 'block' }, process.argv[2],
  { noStats: true, lockWaitMs: Number(process.argv[4]) });
process.exit(rec ? 0 : 3);
`;

function tmpLedger(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-gone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'evidence.jsonl');
}

function crashHoldingLock(file) {
  const r = spawnSync(process.execPath, ['-e', CRASHER, EVIDENCE_JS, file], { timeout: 20000 });
  assert.equal(r.signal, 'SIGKILL', String(r.stderr));
  assert.ok(fs.existsSync(file + '.lock'), 'the crashed writer left its lock');
  return fs.readFileSync(file + '.lock', 'utf8');
}

function seed(file, n) {
  for (let i = 0; i < n; i++) assert.ok(logEvidence({ ...EVENT, payload: 'seed' + i }, file, { noStats: true }));
}

function lines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function leftovers(file) {
  const base = path.basename(file);
  return fs.readdirSync(path.dirname(file)).filter((n) => n !== base);
}

test('a lock left by a writer killed on this machine is broken at once and the record chains on', { skip: SKIP, timeout: 30000 }, (t) => {
  const file = tmpLedger(t);
  seed(file, 2);
  const lastBefore = lines(file)[1].record_hash;
  crashHoldingLock(file);
  const started = Date.now();
  const rec = logEvidence(EVENT, file, { noStats: true, lockWaitMs: 500 });
  assert.ok(rec, 'the record is written');
  assert.ok(Date.now() - started < 500, 'no wait for the stale window');
  assert.equal(rec.prev_hash, lastBefore, 'chains onto the last real line');
  assert.equal(lines(file).length, 3);
  assert.equal(verifyEvidenceLedger(file).valid, true);
  assert.deepEqual(leftovers(file), []);
});

test('a lock held by a live process on this machine is respected', { skip: SKIP, timeout: 30000 }, async (t) => {
  const file = tmpLedger(t);
  seed(file, 1);
  const token = crashHoldingLock(file);
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  await new Promise((r) => child.once('spawn', r));
  const live = token.replace(/^\d+:/, `${child.pid}:`);
  fs.writeFileSync(file + '.lock', live);
  assert.equal(logEvidence(EVENT, file, { noStats: true, lockWaitMs: 300 }), null);
  assert.equal(fs.readFileSync(file + '.lock', 'utf8'), live);
  assert.equal(lines(file).length, 1);
});

test('a lock from another machine, or in the old token form, waits for the stale window', { skip: SKIP, timeout: 30000 }, (t) => {
  const file = tmpLedger(t);
  seed(file, 1);
  const token = crashHoldingLock(file);
  const [pid, rand] = token.split(':');
  for (const other of [`${pid}:${rand}:0000000000000000`, `${pid}:${rand}`]) {
    fs.writeFileSync(file + '.lock', other);
    assert.equal(logEvidence(EVENT, file, { noStats: true, lockWaitMs: 300 }), null, other);
    assert.equal(fs.readFileSync(file + '.lock', 'utf8'), other);
  }
  // Once it is older than the stale window it is broken as before.
  const old = (Date.now() - 60000) / 1000;
  fs.utimesSync(file + '.lock', old, old);
  assert.ok(logEvidence(EVENT, file, { noStats: true, lockWaitMs: 300 }));
  assert.equal(verifyEvidenceLedger(file).valid, true);
});

test('many writers breaking the same dead lock at once write each record once, chain intact', { skip: SKIP, timeout: 60000 }, async (t) => {
  const file = tmpLedger(t);
  seed(file, 2);
  crashHoldingLock(file);
  const N = 8;
  const runs = [];
  for (let i = 0; i < N; i++) {
    runs.push(new Promise((resolve) => {
      const p = spawn(process.execPath, ['-e', WRITER, EVIDENCE_JS, file, String(i), '2000'], { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => resolve({ code, err }));
    }));
  }
  const results = await Promise.all(runs);
  for (const r of results) assert.equal(r.code, 0, r.err);
  const recs = lines(file);
  assert.equal(recs.length, 2 + N);
  assert.equal(new Set(recs.map((r) => r.id)).size, recs.length);
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true);
  assert.deepEqual(leftovers(file), []);
});

test('owner checks: only a token from this machine with a gone process counts', { skip: SKIP }, () => {
  const { hostTag, newLockToken, ownerIsGone } = _lockInternals;
  const tag = hostTag();
  assert.match(newLockToken(), new RegExp(`^${process.pid}:[0-9a-f]{16}:${tag}$`));
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  assert.equal(ownerIsGone(`${dead}:0123456789abcdef:${tag}`), true);
  assert.equal(ownerIsGone(`${dead}:0123456789abcdef`), false);
  assert.equal(ownerIsGone(`${dead}:0123456789abcdef:ffffffffffffffff`), false);
  assert.equal(ownerIsGone(`${process.pid}:0123456789abcdef:${tag}`), false);
  assert.equal(ownerIsGone(`1:0123456789abcdef:${tag}`), false); // init: alive (EPERM or 0)
  for (const bad of ['', null, '0:0123456789abcdef:' + tag, '99999999999:0123456789abcdef:' + tag, `${dead}:xyz:${tag}`, `${dead}:0123456789abcdef:${tag}\n`]) {
    assert.equal(ownerIsGone(bad), false, String(bad));
  }
});
