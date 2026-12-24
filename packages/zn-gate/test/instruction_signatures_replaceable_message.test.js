'use strict';

// A cosign on a trusted PATH folder that this account can change is not run (see lib/instruction-signatures.js). The
// "not verified" message then says so and names the path, so a user with a user-owned Homebrew knows what to set. When
// no cosign was skipped for that reason, the message stays the same as before.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const sig = require('../lib/instruction-signatures');

const posix = process.platform !== 'win32';

// A verifier that always succeeds (the message test only needs to know whether it would run).
function cosignProgram(dir) {
  const bin = path.join(dir, 'cosign');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return bin;
}

// A file with a signature next to it, so that the check goes on to look for a cosign.
function signedFile(t) {
  const proj = tempDir(t, 'zn-replaceable-proj-');
  const key = path.join(proj, 'cosign.pub');
  fs.writeFileSync(key, 'example public key\n');
  const file = path.join(proj, 'CLAUDE.md');
  fs.writeFileSync(file, 'rules\n');
  fs.writeFileSync(file + '.sig', 'good\n');
  const settings = { on: true, key, identity: null, issuer: null, offline: false, cosign: null };
  return { proj, file, settings };
}

test('findCosign records a cosign on a trusted PATH folder that this account can change', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const bin = tempDir(t, 'zn-replaceable-bin-');
  cosignProgram(bin);
  const skipped = [];
  // The account can write the folder: the cosign is not taken, and its path on PATH is recorded.
  assert.equal(sig.findCosign(bin, { trustedDirs: [bin], writableBy: (p) => p, skipped }), null);
  assert.deepEqual(skipped, [path.join(bin, 'cosign')]);
});

test('findCosign records nothing when the cosign is not writable by this account', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const bin = tempDir(t, 'zn-replaceable-safe-');
  const real = cosignProgram(bin);
  const skipped = [];
  const found = sig.findCosign(bin, { trustedDirs: [bin], writableBy: () => null, skipped });
  assert.equal(found, fs.realpathSync(real));
  assert.deepEqual(skipped, []);
});

test('a cosign that was skipped as replaceable: the message says so, names the path and the setting', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const bin = tempDir(t, 'zn-replaceable-brew-');
  cosignProgram(bin);
  const { proj, file, settings } = signedFile(t);
  const r = sig.check([file], settings, [], {
    localOnly: false,
    pathEnv: bin,
    trustedDirs: [bin],
    writableBy: (p) => p,
    projectDir: proj,
  });
  assert.equal(r.warnings.length, 1);
  const want = 'zn: CLAUDE.md has a signature, but it was not checked: the cosign at ' + path.join(bin, 'cosign') +
    ' was not used because this account can replace it. To check it, set instructionSignatureCosign in the zn config' +
    ' to the path of a cosign you trust.';
  assert.equal(r.warnings[0], want);
  assert.doesNotMatch(r.warnings[0], /trusted location/);
});

test('no cosign skipped: the existing "not found in a trusted location" message stays', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const empty = tempDir(t, 'zn-replaceable-none-');
  const { proj, file, settings } = signedFile(t);
  const r = sig.check([file], settings, [], {
    localOnly: false,
    pathEnv: empty,
    trustedDirs: [empty],
    writableBy: (p) => p,
    projectDir: proj,
  });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /is not verified: it has a signature but cosign was not found in a trusted location \(a system folder such as \/usr\/local\/bin, or the path in instructionSignatureCosign\), so it is not verified\./);
});
