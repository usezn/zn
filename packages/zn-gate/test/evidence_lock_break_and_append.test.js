'use strict';

// The checkpoint sidecar lock breaks a stale lock atomically (one holder at a time), and the
// ledger writer reads the last hash and appends through one descriptor.

const test = require('node:test');
const { WIN_SKIP } = require('./helpers/win_skip');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const evidence = require('../lib/evidence');
const ck = require('../lib/evidence_checkpoints');

const CK_JS = path.join(__dirname, '..', 'lib', 'evidence_checkpoints.js');
const EVIDENCE_JS = path.join(__dirname, '..', 'lib', 'evidence.js');
const HOLD_MS = 250;

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function ageFile(file, seconds) {
  const when = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, when, when);
}

const HOLDER = `
const ck = require(process.argv[1]);
const fs = require('fs');
const [sidecar, log, go, hold] = [process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5])];
while (Date.now() < go) { /* start together */ }
try {
  ck._withSidecarLock(sidecar, () => {
    const start = process.hrtime.bigint();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hold);
    fs.appendFileSync(log, start + ' ' + process.hrtime.bigint() + '\\n');
  });
} catch (e) {
  fs.appendFileSync(log + '.busy', 'busy\\n');
}
`;

function holder(sidecar, log, go) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', HOLDER, CK_JS, sidecar, log, String(go), String(HOLD_MS)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, err }));
  });
}

test('waiters that all see a stale sidecar lock never hold it together', async (t) => {
  const dir = tempDir(t, 'zn-ck-break-');
  const sidecar = path.join(dir, 'evidence.checkpoints.jsonl');
  const lock = sidecar + '.lock';
  fs.writeFileSync(lock, 'dead-process-token');
  ageFile(lock, 600);
  const log = path.join(dir, 'holders.log');
  const n = 8;
  const go = Date.now() + 1500; // every interpreter is up before the race starts
  const results = await Promise.all(Array.from({ length: n }, () => holder(sidecar, log, go)));
  for (const r of results) assert.equal(r.code, 0, r.err);
  assert.equal(fs.existsSync(log + '.busy'), false, 'a waiter gave up: the 5 s wait is long enough for 8 x 0.25 s');
  const rows = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ').map(BigInt));
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  assert.equal(rows.length, n, 'every waiter got the lock once, one after the other');
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i - 1][1] <= rows[i][0], 'two processes held the sidecar lock at the same time');
  }
  assert.equal(fs.existsSync(lock), false);
});

test('a live sidecar lock is never broken', (t) => {
  const dir = tempDir(t, 'zn-ck-live-');
  const sidecar = path.join(dir, 'evidence.checkpoints.jsonl');
  const lock = sidecar + '.lock';
  fs.writeFileSync(lock, 'someone-alive');
  let ran = false;
  assert.throws(() => ck._withSidecarLock(sidecar, () => { ran = true; }, { waitMs: 300 }), /Could not acquire checkpoint lock/);
  assert.equal(ran, false);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'someone-alive');
  assert.equal(fs.existsSync(lock + '.break'), false);
  // onBusy gives its own answer instead of an error
  assert.equal(ck._withSidecarLock(sidecar, () => 'ran', { waitMs: 0, onBusy: () => 'busy' }), 'busy');
});

test('a stale sidecar lock is broken, and its new owner releases it', (t) => {
  const dir = tempDir(t, 'zn-ck-stale-');
  const sidecar = path.join(dir, 'evidence.checkpoints.jsonl');
  const lock = sidecar + '.lock';
  fs.writeFileSync(lock, 'dead');
  ageFile(lock, 600);
  let seen = null;
  assert.equal(ck._withSidecarLock(sidecar, () => { seen = fs.readFileSync(lock, 'utf8'); return 'ok'; }), 'ok');
  assert.notEqual(seen, 'dead');
  assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.existsSync(lock + '.break'), false);
});

test('the sidecar lock window stays 15 seconds', (t) => {
  // 12 s old: stale for the ledger lock (10 s) but not for the sidecar lock (15 s).
  const dir = tempDir(t, 'zn-ck-window-');
  const sidecar = path.join(dir, 'evidence.checkpoints.jsonl');
  const lock = sidecar + '.lock';
  fs.writeFileSync(lock, 'busy-checkpoint');
  ageFile(lock, 12);
  assert.throws(() => ck._withSidecarLock(sidecar, () => {}, { waitMs: 200 }), /Could not acquire checkpoint lock/);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'busy-checkpoint');
});

test('the record follows the descriptor, not the path', (t) => {
  // A file swapped in at the path between the hash read and the append must not take the record:
  // the hash came from the file that is open.
  const dir = tempDir(t, 'zn-ev-fd-');
  const file = path.join(dir, 'evidence.jsonl');
  const base = { noStats: true, noAutoCheckpoint: true };
  for (let i = 0; i < 3; i++) assert.ok(evidence.logEvidence({ tool_name: 'bash', payload: `seed-${i}` }, file, base));
  const moved = path.join(dir, 'moved.jsonl');
  let swapped = false;
  const rec = evidence.logEvidence({ tool_name: 'bash', payload: 'after-swap' }, file, {
    ...base,
    _beforeAppend: () => {
      if (swapped) return;
      swapped = true;
      fs.renameSync(file, moved);
      fs.writeFileSync(file, '');
    },
  });
  assert.ok(rec);
  assert.equal(fs.readFileSync(file).length, 0, 'the record landed in the file swapped in at the path');
  const v = evidence.verifyEvidenceLedger(moved);
  assert.equal(v.valid, true);
  assert.equal(v.total, 4);
});

const APPENDER = `
const { logEvidence } = require(process.argv[1]);
const [file, id, n] = [process.argv[2], process.argv[3], Number(process.argv[4])];
for (let i = 0; i < n; i++) {
  if (!logEvidence({ tool_name: 'bash', payload: 'w' + id + '-' + i }, file, { noStats: true, lockWaitMs: 60000 })) process.exit(3);
}
`;

test('four concurrent appenders make one valid chain', async (t) => {
  const dir = tempDir(t, 'zn-ev-four-');
  const file = path.join(dir, 'evidence.jsonl');
  const per = 40;
  const run = (id) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', APPENDER, EVIDENCE_JS, file, String(id), String(per)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, err }));
  });
  const results = await Promise.all([0, 1, 2, 3].map(run));
  for (const r of results) assert.equal(r.code, 0, r.err);
  const v = evidence.verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.equal(v.total, 4 * per);
  const hashes = new Set(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).record_hash));
  assert.equal(hashes.size, 4 * per);
});

test('a waiter that judged the lock stale does not remove a fresh one', (t) => {
  const dir = tempDir(t, 'zn-ck-fresh-');
  const lock = path.join(dir, 'evidence.checkpoints.jsonl.lock');
  fs.writeFileSync(lock, '1:new-owner');
  assert.equal(evidence._lock.breakStaleLock(lock, '2:late-waiter', 15000), true); // retry, nothing removed
  assert.equal(fs.readFileSync(lock, 'utf8'), '1:new-owner');
  assert.equal(fs.existsSync(lock + '.break'), false);
});

test('a second breaker cannot touch the lock while one is breaking', (t) => {
  const dir = tempDir(t, 'zn-ck-second-');
  const lock = path.join(dir, 'evidence.checkpoints.jsonl.lock');
  fs.writeFileSync(lock, 'dead');
  ageFile(lock, 600);
  const inside = [];
  evidence._testHooks.afterMutexCreate = () => {
    inside.push(evidence._lock.breakStaleLock(lock, '2:second', 15000), fs.existsSync(lock));
  };
  t.after(() => { evidence._testHooks.afterMutexCreate = null; });
  assert.equal(evidence._lock.breakStaleLock(lock, '1:first', 15000), true);
  assert.deepEqual(inside, [false, true], 'the second breaker went ahead while the first held the break mutex');
  assert.equal(fs.existsSync(lock), false);
});

test('a pipe at the ledger path is reported as damaged, not thrown', { skip: process.platform === 'win32' && WIN_SKIP.FIFO }, (t) => {
  const dir = tempDir(t, 'zn-ev-fifo-');
  const log = path.join(dir, 'evidence.jsonl');
  require('child_process').execFileSync('mkfifo', [log]);
  const written = [];
  const realWrite = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  let result;
  try {
    result = evidence.logEvidence({ tool_name: 'bash', payload: 'x' }, log, { noAutoCheckpoint: true });
  } finally {
    process.stderr.write = realWrite;
  }
  assert.equal(result, null);
  assert.ok(written.join('').includes('is damaged'), 'no damaged-log warning: ' + written.join(''));
  assert.equal(fs.statSync(log).isFIFO(), true);
  assert.equal(fs.existsSync(log + '.lock'), false);
});
