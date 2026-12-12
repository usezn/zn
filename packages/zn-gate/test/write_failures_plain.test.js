'use strict';

// A write that fails (file size limit, full disk, no permission) is told in plain words with the
// next step, for the evidence log and for the check's test files. The failure is injected into fs;
// nothing here fills a disk. The Python package says the same (tests/test_write_failures_plain.py).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFailure } = require('../lib/errors');

function fsFailure(code) {
  const e = new Error(`${code}: simulated, write`);
  e.code = code;
  return e;
}

function captureStderr(fn) {
  const orig = process.stderr.write;
  let out = '';
  process.stderr.write = (chunk) => { out += chunk; return true; };
  try { fn(); } finally { process.stderr.write = orig; }
  return out;
}

test('writeFailure gives the reason and the next step for the common write errors', () => {
  assert.deepEqual(writeFailure(fsFailure('EFBIG')), {
    why: 'the file is larger than this system allows',
    next: 'Raise the file size limit for your account (ulimit -f), then run the command again.',
  });
  assert.equal(writeFailure(fsFailure('ENOSPC')).why, 'the disk is full');
  assert.equal(writeFailure(fsFailure('EACCES')).why, 'permission denied');
  assert.equal(writeFailure(fsFailure('EROFS')).why, 'the disk is read-only');
  assert.deepEqual(writeFailure(fsFailure('EIO')), { why: 'EIO', next: '' });
});

test('the evidence log says why it could not be written and what to do', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-write-plain-'));
  const file = path.join(dir, 'evidence.jsonl');
  const realOpen = fs.openSync;
  try {
    delete require.cache[require.resolve('../lib/evidence')];
    const evidence = require('../lib/evidence');
    fs.openSync = function (p, ...rest) {
      if (p === file) throw fsFailure('EFBIG');
      return realOpen.call(this, p, ...rest);
    };
    let r;
    const err = captureStderr(() => { r = evidence.logEvidence({ payload: 'example', tool_name: 'bash' }, file); });
    assert.equal(r, null);
    assert.ok(err.includes(`cannot write to the evidence log ${file} (the file is larger than this system allows).`), err);
    assert.match(err, /Events are not being recorded; the log is left as it is\. Raise the file size limit/);
    assert.doesNotMatch(err, /EFBIG/);
  } finally {
    fs.openSync = realOpen;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check names the temporary folder and the next step when its test files cannot be written', async () => {
  const realWrite = fs.writeFileSync;
  const { check } = require('../lib/check');
  try {
    fs.writeFileSync = function (p, ...rest) {
      if (String(p).includes('zn-check-')) throw fsFailure('ENOSPC');
      return realWrite.call(this, p, ...rest);
    };
    await assert.rejects(() => check({}), (e) => {
      assert.ok(e.message.includes(`the check could not write its test files in the temporary folder ${os.tmpdir()} (the disk is full).`), e.message);
      assert.match(e.message, /Free some space, then run the command again\.$/);
      assert.doesNotMatch(e.message, /ENOSPC/);
      return true;
    });
  } finally {
    fs.writeFileSync = realWrite;
  }
});

test('a file size limit on Windows does not mention ulimit', () => {
  const r = writeFailure(fsFailure('EFBIG'), 'win32');
  assert.equal(r.why, 'the file is larger than this system allows');
  assert.doesNotMatch(r.next, /ulimit/);
  assert.match(r.next, /ZN_HOME/);
  assert.match(writeFailure(fsFailure('EFBIG'), 'linux').next, /ulimit -f/);
});

test('check says why when the temporary folder cannot be created', async () => {
  const realMkdtemp = fs.mkdtempSync;
  const { check } = require('../lib/check');
  try {
    fs.mkdtempSync = function (p, ...rest) {
      if (String(p).includes('zn-check-')) throw fsFailure('ENOSPC');
      return realMkdtemp.call(this, p, ...rest);
    };
    await assert.rejects(() => check({}), (e) => {
      assert.ok(e.message.includes(`the check could not write its test files in the temporary folder ${os.tmpdir()} (the disk is full).`), e.message);
      assert.doesNotMatch(e.message, /ENOSPC/);
      return true;
    });
  } finally {
    fs.mkdtempSync = realMkdtemp;
  }
});
