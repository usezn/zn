'use strict';

// Stress tests for the evidence log lock: a writer killed while it holds the lock, more than 30
// writers at once, a slow disk, and a reader that verifies the chain while a record is being written.
//
// Children print "ready" and wait for a "go" line on stdin, so the start is synchronised with pipes,
// not with timers. The parent reacts to messages from the children; nothing waits for a fixed time.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { verifyEvidenceLedger, logEvidence } = require('../lib/evidence');

const EVIDENCE_JS = path.join(__dirname, '..', 'lib', 'evidence.js');
const POSIX = process.platform !== 'win32';
const SKIP = POSIX ? false : 'needs POSIX signals and blocking pipes';

const WRITERS = 34; // more than 30
const PER_WRITER = 3;

function tmpLedger(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-stress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'evidence.jsonl');
}

function lines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function leftovers(file) {
  const base = path.basename(file);
  return fs.readdirSync(path.dirname(file)).filter((n) => n !== base);
}

function seed(file, n) {
  for (let i = 0; i < n; i++) {
    assert.ok(logEvidence({ agent: 'seed', phase: 'p', tool_name: 't', payload: 'seed' + i, verdict: 'allow' }, file, { noStats: true }));
  }
}

// A child process with line-based messages in both directions.
function child(code, args) {
  const p = spawn(process.execPath, ['-e', code, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const c = { p, err: '', buf: '', waiters: [], seen: [] };
  p.stderr.on('data', (d) => { c.err += d; });
  p.stdout.on('data', (d) => {
    c.buf += d;
    let i;
    while ((i = c.buf.indexOf('\n')) >= 0) {
      const msg = c.buf.slice(0, i);
      c.buf = c.buf.slice(i + 1);
      const w = c.waiters.findIndex((x) => x.msg === msg);
      if (w >= 0) c.waiters.splice(w, 1)[0].resolve(); else c.seen.push(msg);
    }
  });
  c.closed = new Promise((resolve) => p.on('close', (code, signal) => resolve({ code, signal, err: c.err })));
  c.when = (msg) => new Promise((resolve) => {
    const i = c.seen.indexOf(msg);
    if (i >= 0) { c.seen.splice(i, 1); resolve(); } else c.waiters.push({ msg, resolve });
  });
  c.say = (msg) => { try { p.stdin.write(msg + '\n'); } catch { /* child gone */ } };
  c.kill = () => { try { p.kill('SIGKILL'); } catch { /* gone */ } };
  return c;
}

// Blocks until the parent sends the line `want` (or closes stdin).
const BLOCK_ON_STDIN = `
function waitFor(want) {
  const b = Buffer.alloc(1); let s = '';
  for (;;) {
    let n;
    try { n = require('fs').readSync(0, b, 0, 1, null); } catch (e) { if (e.code === 'EAGAIN') continue; if (e.code === 'EOF') return; throw e; }
    if (n === 0) return;
    if (b[0] === 10) { if (s === want) return; s = ''; } else s += String.fromCharCode(b[0]);
  }
}
`;

// A writer: says "ready", waits for "go", appends its records, exits 0 when all were written.
const WRITER = BLOCK_ON_STDIN + `
const { logEvidence } = require(process.argv[1]);
const [file, id, n, wait] = [process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5])];
process.stdout.write('ready\\n');
waitFor('go');
for (let i = 0; i < n; i++) {
  const rec = logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'w' + id + '-' + i, verdict: 'block' }, file, { noStats: true, lockWaitMs: wait });
  if (!rec) process.exit(3);
}
`;

// Takes the lock, tells the parent, and hangs just before it appends until it is killed.
const HOLDER = BLOCK_ON_STDIN + `
const { logEvidence } = require(process.argv[1]);
logEvidence({ agent: 'holder', phase: 'p', tool_name: 't', payload: 'holder', verdict: 'allow' }, process.argv[2],
  { noStats: true, _beforeAppend: () => { process.stdout.write('holding\\n'); waitFor('never'); } });
`;

// Makes every open, read, write, rename and unlink slow: a slow disk. The delay is the simulated
// condition; no test waits on it for synchronisation.
const SLOW_DISK = `
const fs = require('fs');
const stall = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
for (const name of ['writeSync', 'openSync', 'readSync', 'renameSync', 'unlinkSync']) {
  const orig = fs[name];
  fs[name] = function (...a) { stall(); return orig.apply(this, a); };
}
`;

async function startWriters(file, count, per, wait, prelude) {
  const ws = [];
  for (let i = 0; i < count; i++) ws.push(child((prelude || '') + WRITER, [EVIDENCE_JS, file, String(i), String(per), String(wait)]));
  await Promise.all(ws.map((w) => w.when('ready')));
  return ws;
}

function release(ws) {
  for (const w of ws) w.say('go');
  return Promise.all(ws.map((w) => w.closed));
}

function payloadsOf(recs) {
  return recs.map((r) => String(r.payload_preview || r.payload || '')).filter((p) => /^w\d+-\d+$/.test(p)).sort();
}

function expectedPayloads(count, per) {
  const out = [];
  for (let i = 0; i < count; i++) for (let j = 0; j < per; j++) out.push(`w${i}-${j}`);
  return out.sort();
}

test('more than 30 writers at once lose nothing, duplicate nothing and keep the chain', { skip: SKIP, timeout: 120000 }, async (t) => {
  const file = tmpLedger(t);
  const ws = await startWriters(file, WRITERS, PER_WRITER, 60000);
  t.after(() => ws.forEach((w) => w.kill()));
  const results = await release(ws);
  for (const r of results) assert.equal(r.code, 0, r.err);
  const recs = lines(file);
  assert.equal(recs.length, WRITERS * PER_WRITER);
  assert.deepEqual(payloadsOf(recs), expectedPayloads(WRITERS, PER_WRITER));
  assert.equal(new Set(recs.map((r) => r.id)).size, recs.length, 'ids are unique');
  assert.equal(new Set(recs.map((r) => r.record_hash)).size, recs.length, 'hashes are unique');
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.equal(v.total, WRITERS * PER_WRITER);
  assert.deepEqual(leftovers(file), []);
});

test('a writer killed with SIGKILL while it holds the lock: waiting writers recover, no record lost or doubled', { skip: SKIP, timeout: 120000 }, async (t) => {
  const file = tmpLedger(t);
  seed(file, 2);
  const holder = child(HOLDER, [EVIDENCE_JS, file]);
  t.after(() => holder.kill());
  await holder.when('holding');
  assert.ok(fs.existsSync(file + '.lock'), 'the holder owns the lock');

  const N = 12;
  const ws = await startWriters(file, N, 2, 60000);
  t.after(() => ws.forEach((w) => w.kill()));
  // Every writer is told to go while the holder is alive, so they start against a live lock; then
  // the holder is killed and they must take over its lock without waiting for the stale window.
  const done = release(ws);
  holder.kill();
  const killed = await holder.closed;
  assert.equal(killed.signal, 'SIGKILL');

  for (const r of await done) assert.equal(r.code, 0, r.err);
  const recs = lines(file);
  assert.equal(recs.length, 2 + N * 2, 'the killed writer wrote nothing, every other record is there once');
  assert.deepEqual(payloadsOf(recs), expectedPayloads(N, 2));
  assert.equal(new Set(recs.map((r) => r.id)).size, recs.length);
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.deepEqual(leftovers(file), []);
});

test('on a slow disk writers still lose nothing and keep the chain', { skip: SKIP, timeout: 120000 }, async (t) => {
  const file = tmpLedger(t);
  const COUNT = 8;
  const ws = await startWriters(file, COUNT, PER_WRITER, 120000, SLOW_DISK);
  t.after(() => ws.forEach((w) => w.kill()));
  for (const r of await release(ws)) assert.equal(r.code, 0, r.err);
  const recs = lines(file);
  assert.equal(recs.length, COUNT * PER_WRITER);
  assert.deepEqual(payloadsOf(recs), expectedPayloads(COUNT, PER_WRITER));
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.deepEqual(leftovers(file), []);
});

test('a short wait on a lock held by a stalled live writer skips the record and writes nothing', { skip: SKIP, timeout: 60000 }, async (t) => {
  const file = tmpLedger(t);
  const holder = child(HOLDER, [EVIDENCE_JS, file]);
  t.after(() => holder.kill());
  await holder.when('holding');
  const ws = await startWriters(file, 1, 1, 100);
  t.after(() => ws.forEach((w) => w.kill()));
  const [r] = await release(ws);
  assert.equal(r.code, 3, 'the hook-style writer gives up after its wait');
  assert.equal(fs.existsSync(file) ? lines(file).length : 0, 0, 'nothing was written without the lock');
  assert.ok(fs.existsSync(file + '.lock'), 'the live owner keeps its lock');
});

// Writes a record in two halves: the first half reaches the file, the writer reports it and waits for
// "go" before the second half. This is what a reader sees when it looks at the log mid-write.
const HALF_WRITER = BLOCK_ON_STDIN + `
const fs = require('fs');
const orig = fs.writeSync;
fs.writeSync = function (fd, data, ...rest) {
  if (typeof data === 'string' && data.startsWith('{"id":"ev_')) {
    const buf = Buffer.from(data, 'utf8');
    const cut = Math.floor(buf.length / 2);
    orig.call(fs, fd, buf.subarray(0, cut));
    process.stdout.write('half\\n');
    waitFor('go');
    return cut + orig.call(fs, fd, buf.subarray(cut));
  }
  return orig.call(fs, fd, data, ...rest);
};
const { logEvidence } = require(process.argv[1]);
const rec = logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'half', verdict: 'block' }, process.argv[2], { noStats: true });
process.exit(rec ? 0 : 3);
`;

test('verify during a half-written record reports an incomplete tail, not tampering, and passes once it is complete', { skip: SKIP, timeout: 60000 }, async (t) => {
  const file = tmpLedger(t);
  seed(file, 3);
  const w = child(HALF_WRITER, [EVIDENCE_JS, file]);
  t.after(() => w.kill());
  await w.when('half');
  const mid = verifyEvidenceLedger(file);
  assert.equal(mid.valid, false);
  assert.equal(mid.truncated_tail, true, mid.error);
  assert.equal(mid.verified, 3, 'the three complete records still verify');
  assert.doesNotMatch(mid.error, /Tamper|hash mismatch|Broken chain/);
  w.say('go');
  const end = await w.closed;
  assert.equal(end.code, 0, end.err);
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.equal(v.total, 4);
});

test('verify in a loop while several writers append never reports tampering', { skip: SKIP, timeout: 120000 }, async (t) => {
  const file = tmpLedger(t);
  const COUNT = 6;
  const PER = 10;
  const ws = await startWriters(file, COUNT, PER, 60000);
  t.after(() => ws.forEach((w) => w.kill()));
  let running = true;
  const done = release(ws).then((r) => { running = false; return r; });
  while (running) {
    const v = verifyEvidenceLedger(file);
    assert.ok(v.valid || v.truncated_tail === true, `a verify run during the writes failed: ${v.error}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (const r of await done) assert.equal(r.code, 0, r.err);
  const v = verifyEvidenceLedger(file);
  assert.equal(v.valid, true, v.error);
  assert.equal(v.total, COUNT * PER);
});

test('a record that completes between the verify read and its tail check is not reported as damage', { skip: SKIP }, (t) => {
  const file = tmpLedger(t);
  seed(file, 3);
  const full = file + '.full';
  fs.copyFileSync(file, full);
  assert.ok(logEvidence({ agent: 'w', phase: 'p', tool_name: 't', payload: 'late', verdict: 'block' }, full, { noStats: true }));
  const last = Buffer.from(fs.readFileSync(full, 'utf8').split('\n').filter(Boolean).pop() + '\n');
  const cut = Math.floor(last.length / 2);
  fs.appendFileSync(file, last.subarray(0, cut));
  // The writer finishes its record right after verify has read the log: simulated when verify
  // closes the file it read.
  const origOpen = fs.openSync;
  const origClose = fs.closeSync;
  let readFd = null;
  let finished = false;
  fs.openSync = function (p, ...rest) {
    const fd = origOpen.call(this, p, ...rest);
    if (p === file && readFd === null) readFd = fd;
    return fd;
  };
  fs.closeSync = function (fd) {
    const r = origClose.call(this, fd);
    if (fd === readFd && !finished) {
      finished = true;
      fs.appendFileSync(file, last.subarray(cut));
    }
    return r;
  };
  let v;
  try { v = verifyEvidenceLedger(file); } finally { fs.openSync = origOpen; fs.closeSync = origClose; }
  assert.ok(finished, 'the record was completed after the read');
  assert.ok(v.valid || v.truncated_tail === true, 'reported: ' + v.error);
  assert.equal(v.truncated_tail, true, 'verify judged the bytes it read, which end mid-record');
  assert.equal(v.verified, 3);
  const after = verifyEvidenceLedger(file);
  assert.equal(after.valid, true, after.error);
  assert.equal(after.total, 4);
});
