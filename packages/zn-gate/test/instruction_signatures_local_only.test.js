'use strict';

process.env.ZN_STATS = 'off';

// With ZN_LOCAL_ONLY set, the signed instruction file check never starts cosign unless the person chose the offline
// setting, and a file is never reported as verified without the log check. A stub cosign records its arguments.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const sig = require('../lib/instruction-signatures');
const { tempDir } = require('./helpers/tmp');

const posix = process.platform !== 'win32';

function stub(dir) {
  const bin = path.join(dir, 'cosign');
  fs.writeFileSync(bin, ['#!/bin/sh', 'echo "$@" >> "$(dirname "$0")/cosign.log"', 'exit 0'].join('\n') + '\n', { mode: 0o755 });
  return bin;
}

function setup(t) {
  const dir = tempDir(t, 'zn-sig-lo-');
  const file = path.join(dir, 'CLAUDE.md');
  fs.writeFileSync(file, 'Run the tests.\n');
  fs.writeFileSync(file + '.sig', 'x\n');
  const key = path.join(dir, 'cosign.pub');
  fs.writeFileSync(key, 'example public key\n');
  return { dir, file, key, tool: posix ? stub(dir) : null, log: path.join(dir, 'cosign.log') };
}

test('ZN_LOCAL_ONLY without the offline setting: cosign is not started, file is not verified', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const e = setup(t);
  const before = process.env.ZN_LOCAL_ONLY;
  process.env.ZN_LOCAL_ONLY = '1';
  try {
    const settings = sig.settingsOf({ instructionSignatures: true, instructionSignatureKey: e.key });
    assert.equal(sig.statusOf(e.file, settings, { tool: e.tool }), 'local_only');
    const res = sig.check([e.file], settings, [], { tool: e.tool });
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /not verified/);
    assert.match(res.warnings[0], /ZN_LOCAL_ONLY/);
    assert.ok(!fs.existsSync(e.log), 'cosign was never started');
  } finally {
    if (before === undefined) delete process.env.ZN_LOCAL_ONLY; else process.env.ZN_LOCAL_ONLY = before;
  }
});

test('ZN_LOCAL_ONLY with the offline setting: cosign runs with the log check off', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const e = setup(t);
  const settings = sig.settingsOf({ instructionSignatures: true, instructionSignatureKey: e.key, instructionSignatureOffline: true });
  assert.equal(sig.statusOf(e.file, settings, { tool: e.tool, localOnly: true }), 'verified');
  assert.match(fs.readFileSync(e.log, 'utf8'), /--insecure-ignore-tlog=true/);
});

test('without ZN_LOCAL_ONLY nothing changes (control)', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const e = setup(t);
  const settings = sig.settingsOf({ instructionSignatures: true, instructionSignatureKey: e.key });
  assert.equal(sig.statusOf(e.file, settings, { tool: e.tool, localOnly: false }), 'verified');
  assert.doesNotMatch(fs.readFileSync(e.log, 'utf8'), /insecure-ignore-tlog/);
});
