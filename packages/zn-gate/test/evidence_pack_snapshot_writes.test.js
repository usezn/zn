'use strict';
// evidence pack: the private copy of the log. A write that takes fewer bytes than asked is finished,
// a write that makes no progress or a failed close of the copy stops the pack (nothing is written
// from an incomplete copy). Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const evidence = require('../lib/evidence');

const GENESIS = '0'.repeat(64);

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-snap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let prev = GENESIS;
  const lines = [];
  for (let i = 0; i < 3; i++) {
    const base = {
      id: `ev_test_${i}`, timestamp: `2026-11-0${i + 1}T10:00:00.000Z`, agent_environment: 'agent-a', phase: 'tool-call',
      tool_name: 'shell', payload_sha256: '0'.repeat(64), payload_preview: `preview ${i}`, verdict: 'allow', rule: null,
      reason: null, confidence: 1, latency_us: 3, engine: 'e', prev_hash: prev,
    };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    lines.push(JSON.stringify({ ...base, record_hash: hash }));
    prev = hash;
  }
  const log = path.join(dir, 'evidence.jsonl');
  const data = lines.join('\n') + '\n';
  fs.writeFileSync(log, data);
  return { dir, log, out: path.join(dir, 'pack'), data };
}

// Finds the file descriptor of the private copy (the only file opened with 'wx' and named evidence.jsonl
// inside a work folder) while a test mocks the fs calls on it.
function watchCopy(t) {
  const state = { fd: null };
  const realOpen = fs.openSync;
  t.mock.method(fs, 'openSync', (p, ...rest) => {
    const fd = realOpen.call(fs, p, ...rest);
    if (typeof p === 'string' && rest[0] === 'wx' && path.basename(p) === 'evidence.jsonl') state.fd = fd;
    return fd;
  });
  return state;
}

const OPTS = { generator: 'test', includePreview: true, now: new Date('2026-11-27T10:00:00Z') };

test('copy: a short write is finished, so the pack has every byte', (t) => {
  const s = setup(t);
  const copy = watchCopy(t);
  const real = fs.writeSync;
  let shortWrites = 0;
  t.mock.method(fs, 'writeSync', (fd, buf, off, len, ...rest) => {
    if (fd === copy.fd && typeof len === 'number' && len > 7) { shortWrites++; return real.call(fs, fd, buf, off, 7, ...rest); }
    return real.call(fs, fd, buf, off, len, ...rest);
  });
  evidence.writeEvidencePack(s.out, OPTS, s.log);
  assert.ok(shortWrites > 1, 'the writes were cut short');
  assert.equal(fs.readFileSync(path.join(s.out, 'records.jsonl'), 'utf8'), s.data);
});

test('copy: a write that makes no progress stops the pack and writes nothing', (t) => {
  const s = setup(t);
  const copy = watchCopy(t);
  const real = fs.writeSync;
  let calls = 0;
  t.mock.method(fs, 'writeSync', (fd, buf, off, len, ...rest) => {
    if (fd === copy.fd) {
      calls++;
      if (calls === 1) return real.call(fs, fd, buf, off, Math.min(5, len), ...rest);
      return 0;
    }
    return real.call(fs, fd, buf, off, len, ...rest);
  });
  assert.throws(() => evidence.writeEvidencePack(s.out, OPTS, s.log), /Cannot make a private copy of the evidence log/);
  assert.equal(fs.existsSync(s.out), false);
});

test('copy: a failed close of the copy is reported, not ignored', (t) => {
  const s = setup(t);
  const copy = watchCopy(t);
  const real = fs.closeSync;
  t.mock.method(fs, 'closeSync', (fd) => {
    real.call(fs, fd);
    if (fd === copy.fd) { const e = new Error('EIO: i/o error, close'); e.code = 'EIO'; throw e; }
  });
  assert.throws(() => evidence.writeEvidencePack(s.out, OPTS, s.log), /Cannot make a private copy of the evidence log: EIO/);
  assert.equal(fs.existsSync(s.out), false);
});
