'use strict';

// A write cut off in the last record no longer stops the log (the cut bytes are set aside and
// the chain continues), and a lock left by a killed writer is broken at once.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { logEvidence, verifyEvidenceLedger } = require('../lib/evidence');

function tmpLedger(n = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-cut-'));
  const file = path.join(dir, 'evidence.jsonl');
  for (let i = 0; i < n; i++) logEvidence({ payload: `example-${i}`, tool_name: 'bash' }, file);
  return { dir, file };
}

function captureStderr(fn) {
  const orig = process.stderr.write;
  let out = '';
  process.stderr.write = (s) => { out += s; return true; };
  try { return { result: fn(), out }; } finally { process.stderr.write = orig; }
}

function asideFiles(dir) {
  return fs.readdirSync(dir).filter((n) => n.startsWith('evidence.jsonl.truncated-'));
}

test('a cut-off last record is set aside and recording continues on a valid chain', () => {
  const { dir, file } = tmpLedger(3);
  try {
    const data = fs.readFileSync(file);
    fs.writeFileSync(file, data.subarray(0, data.length - 40));
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const cut = lines[lines.length - 1];
    const lastGood = JSON.parse(lines[1]).record_hash;
    assert.equal(verifyEvidenceLedger(file).truncated_tail, true);

    const { result: rec, out } = captureStderr(() => logEvidence({ payload: 'after', tool_name: 'bash' }, file));
    assert.ok(rec, 'the event is recorded');
    assert.equal(rec.prev_hash, lastGood);
    assert.match(out, /was cut off/);
    assert.match(out, /truncated-/);
    const asides = asideFiles(dir);
    assert.equal(asides.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, asides[0]), 'utf8'), cut);
    const v = verifyEvidenceLedger(file);
    assert.equal(v.valid, true, v.error);
    assert.equal(v.total, 3);
    // And it keeps working.
    assert.ok(logEvidence({ payload: 'again', tool_name: 'bash' }, file));
    assert.equal(verifyEvidenceLedger(file).total, 4);
    assert.equal(asideFiles(dir).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a ledger that is only a cut-off first record restarts from genesis', () => {
  const { dir, file } = tmpLedger(1);
  try {
    const data = fs.readFileSync(file);
    fs.writeFileSync(file, data.subarray(0, 30));
    const { result: rec } = captureStderr(() => logEvidence({ payload: 'after' }, file));
    assert.ok(rec);
    assert.equal(rec.prev_hash, '0'.repeat(64));
    assert.equal(verifyEvidenceLedger(file).valid, true);
    assert.equal(asideFiles(dir).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('other damage is not repaired: an edited last line stays fail closed', () => {
  const { dir, file } = tmpLedger(2);
  try {
    // Not a record start, and no trailing newline.
    fs.appendFileSync(file, 'garbage');
    const before = fs.readFileSync(file);
    const { result: rec } = captureStderr(() => logEvidence({ payload: 'after' }, file));
    assert.equal(rec, null);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(asideFiles(dir).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a broken last line that ends with a newline is not repaired', () => {
  const { dir, file } = tmpLedger(2);
  try {
    fs.appendFileSync(file, '{"id":"ev_1","broken\n');
    const before = fs.readFileSync(file);
    const { result: rec } = captureStderr(() => logEvidence({ payload: 'after' }, file));
    assert.equal(rec, null);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(asideFiles(dir).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function deadPid() {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
  return Number(r.stdout.toString());
}

test('a fresh lock whose owner process is dead is broken at once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-deadlock-'));
  const file = path.join(dir, 'evidence.jsonl');
  try {
    fs.writeFileSync(`${file}.lock`, `${deadPid()}:0123456789abcdef`);
    const t0 = Date.now();
    const rec = logEvidence({ payload: 'x' }, file);
    assert.ok(rec, 'the record is written');
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
    assert.equal(fs.existsSync(`${file}.lock`), false);
    assert.equal(verifyEvidenceLedger(file).valid, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fresh lock whose owner is alive, or whose token is unreadable, is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-livelock-'));
  const file = path.join(dir, 'evidence.jsonl');
  try {
    for (const token of [`${process.ppid}:0123456789abcdef`, '', 'not-a-token']) {
      fs.writeFileSync(`${file}.lock`, token);
      const { result: rec } = captureStderr(() => logEvidence({ payload: 'x' }, file, { lockWaitMs: 150 }));
      assert.equal(rec, null, `token ${JSON.stringify(token)}`);
      assert.equal(fs.readFileSync(`${file}.lock`, 'utf8'), token);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
