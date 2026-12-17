'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const evidence = require('../lib/evidence');
const ck = require('../lib/evidence_checkpoints');
const { checkAppendTarget } = require('../lib/safe-write');

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zn-hardlink-test-'));
}

test('checkAppendTarget refuses hard links and foreign owners', () => {
  const dir = mkTmp();
  try {
    const f = path.join(dir, 'ok.txt');
    fs.writeFileSync(f, '');
    const st = fs.statSync(f);
    assert.doesNotThrow(() => checkAppendTarget(st, f));

    assert.throws(
      () => checkAppendTarget({ isFile: () => true, nlink: 2, uid: st.uid }, f),
      (err) => err && err.code === 'ELINK' && /hard link/.test(err.message)
    );

    if (process.platform !== 'win32' && typeof process.geteuid === 'function') {
      assert.throws(
        () => checkAppendTarget({ isFile: () => true, nlink: 1, uid: process.geteuid() + 1 }, f),
        (err) => err && err.code === 'EFOREIGN' && /another user/.test(err.message)
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('logEvidence refuses a hard-linked ledger without writing or chmodding', (t) => {
  const dir = mkTmp();
  try {
    const victim = path.join(dir, 'victim.txt');
    fs.writeFileSync(victim, '');
    if (process.platform !== 'win32') fs.chmodSync(victim, 0o644);
    const ledger = path.join(dir, 'evidence.jsonl');
    try {
      fs.linkSync(victim, ledger);
    } catch (e) {
      t.skip(`hard links not supported here (${e.code || e.message})`);
      return;
    }

    const res = evidence.logEvidence(
      { layer: 'hook', decision: 'allow', payload: 'ok' },
      ledger,
      { noAutoCheckpoint: true }
    );
    assert.equal(res, null);
    assert.equal(fs.readFileSync(victim, 'utf8'), '');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(victim).mode & 0o777, 0o644);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('appendLineFsync refuses a hard-linked checkpoint sidecar without writing or chmodding', (t) => {
  const dir = mkTmp();
  try {
    const victim = path.join(dir, 'victim.jsonl');
    fs.writeFileSync(victim, 'keep\n');
    if (process.platform !== 'win32') fs.chmodSync(victim, 0o644);
    const sidecar = path.join(dir, 'evidence.checkpoints.jsonl');
    try {
      fs.linkSync(victim, sidecar);
    } catch (e) {
      t.skip(`hard links not supported here (${e.code || e.message})`);
      return;
    }

    assert.throws(
      () => ck.appendLineFsync(sidecar, '{"seq":1}'),
      (err) => err && err.code === 'ELINK' && /hard link/.test(err.message)
    );
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep\n');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(victim).mode & 0o777, 0o644);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
