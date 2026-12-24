'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const EVIDENCE_PATH = require.resolve('../lib/evidence');
// A fresh module per use: the write warning is rate limited per module instance.
function fresh() { delete require.cache[EVIDENCE_PATH]; return require(EVIDENCE_PATH); }

const skip = process.platform === 'win32' ? 'POSIX symlinks only' : false;
const ev = (p) => ({ agent: 'test-agent', phase: 'tool-call', tool_name: 'bash', payload: p, verdict: 'allow' });

function tmp() { return fs.mkdtempSync(path.join(process.env.ZN_TEST_TMP || os.tmpdir(), 'zn-evsym-')); }

function captureStderr(fn) {
  const orig = process.stderr.write;
  let out = '';
  process.stderr.write = (c) => { out += c; return true; };
  try { fn(); } finally { process.stderr.write = orig; }
  return out;
}

test('a symlinked evidence log is refused and its target is left alone', { skip }, () => {
  const dir = tmp();
  const target = path.join(dir, 'other.txt');
  fs.writeFileSync(target, 'precious\n', { mode: 0o644 });
  fs.chmodSync(target, 0o644);
  const log = path.join(dir, 'evidence.jsonl');
  fs.symlinkSync(target, log);
  const { logEvidence } = fresh();
  const err = captureStderr(() => { assert.equal(logEvidence(ev('x'), log), null); });
  assert.match(err, /symbolic link/);
  assert.match(err, /Remove the link/);
  assert.ok(err.includes(log));
  assert.equal(fs.readFileSync(target, 'utf8'), 'precious\n');
  assert.equal(fs.statSync(target).mode & 0o777, 0o644);
});

test('a dangling symlink at the log path is refused and not created through', { skip }, () => {
  const dir = tmp();
  const target = path.join(dir, 'missing.txt');
  const log = path.join(dir, 'evidence.jsonl');
  fs.symlinkSync(target, log);
  const { logEvidence } = fresh();
  captureStderr(() => { assert.equal(logEvidence(ev('x'), log), null); });
  assert.equal(fs.existsSync(target), false);
});

test('a symlinked lock path is refused and its target is left alone', { skip }, () => {
  const dir = tmp();
  const target = path.join(dir, 'other.txt');
  fs.writeFileSync(target, 'precious\n');
  const log = path.join(dir, 'evidence.jsonl');
  fs.symlinkSync(target, log + '.lock');
  const { logEvidence } = fresh();
  captureStderr(() => { assert.equal(logEvidence(ev('x'), log, { lockWaitMs: 100 }), null); });
  assert.equal(fs.readFileSync(target, 'utf8'), 'precious\n');
});

test('a normal log still appends and the chain verifies', { skip }, () => {
  const dir = tmp();
  const log = path.join(dir, 'evidence.jsonl');
  const { logEvidence, verifyEvidenceLedger } = fresh();
  assert.ok(logEvidence(ev('a'), log));
  assert.ok(logEvidence(ev('b'), log));
  assert.equal(fs.statSync(log).mode & 0o777, 0o600);
  assert.equal(verifyEvidenceLedger(log).valid, true);
});
