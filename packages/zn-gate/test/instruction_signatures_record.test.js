'use strict';

// What the signed instruction files check remembers after a signature that was not verified, and the environment cosign gets.
// A fake cosign (a shell script) stands in for the real one.

const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sig = require('../lib/instruction-signatures');
const { tempDir } = require('./helpers/tmp');

const test = (name, fn) => nodeTest(name, { skip: process.platform === 'win32' && 'the fake cosign is a shell script' }, fn);

function setup(t) {
  const dir = tempDir(t, 'zn-sigrec-');
  const tool = path.join(dir, 'cosign');
  fs.writeFileSync(tool, '#!/bin/sh\nenv > "' + path.join(dir, 'env.log') + '"\nfor last; do :; done\ngrep -q good "$last.sig"\n', { mode: 0o755 });
  const key = path.join(dir, 'cosign.pub');
  fs.writeFileSync(key, 'example public key\n');
  const file = path.join(dir, 'CLAUDE.md');
  const settings = { on: true, key };
  const check = (seen, over = {}) => sig.check([file], { ...settings, ...over }, seen, { tool, localOnly: false, projectDir: dir });
  return { dir, file, check, write: (s) => fs.writeFileSync(file, s), sign: (s) => fs.writeFileSync(file + '.sig', s), unsign: () => fs.unlinkSync(file + '.sig') };
}

test('a changed file whose signature failed is still reported when the signature is deleted', (t) => {
  const s = setup(t);
  s.write('one\n'); s.sign('good\n');
  let r = s.check([]);
  assert.deepEqual(r.warnings, []);
  s.write('two\n'); s.sign('bad\n');
  r = s.check(r.seen);
  assert.match(r.warnings.join(), /its signature does not verify/);
  s.unsign();
  r = s.check(r.seen);
  assert.match(r.warnings.join(), /changed since zn last checked it and has no signature/);
  assert.deepEqual(s.check(r.seen).warnings, [], 'reported once');
});

test('a file first seen with a signature that was not verified is reported when the signature is deleted', (t) => {
  for (const over of [{}, { key: '' }]) {
    const s = setup(t);
    s.write('one\n'); s.sign('bad\n');
    let r = s.check([], over);
    assert.equal(r.warnings.length, 1);
    r = s.check(r.seen, over);
    assert.equal(r.seen.length, 1);
    s.unsign();
    r = s.check(r.seen, over);
    assert.match(r.warnings.join(), /had a signature zn could not verify, and now has no signature/);
    assert.deepEqual(s.check(r.seen, over).warnings, [], 'reported once');
  }
});

test('a file that verifies after a failed check records its content', (t) => {
  const s = setup(t);
  s.write('one\n'); s.sign('bad\n');
  let r = s.check([]);
  s.sign('good\n');
  r = s.check(r.seen);
  assert.deepEqual(r.warnings, []);
  s.unsign();
  assert.deepEqual(s.check(r.seen).warnings, []);
});

test('cosign gets a reduced environment and the home of the account', (t) => {
  const s = setup(t);
  const set = { SIGSTORE_ROOT_FILE: '/example/root.pem', SIGSTORE_REKOR_PUBLIC_KEY: '/example/rekor.pub', COSIGN_EXPERIMENTAL: '1', TUF_ROOT: '/example/tuf', EXAMPLE_FLAG: '1', HOME: s.dir, HTTPS_PROXY: 'http://proxy.example.com:3128' };
  const before = {};
  for (const [k, v] of Object.entries(set)) { before[k] = process.env[k]; process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  s.write('one\n'); s.sign('good\n');
  assert.deepEqual(s.check([]).warnings, []);
  const env = fs.readFileSync(path.join(s.dir, 'env.log'), 'utf8');
  assert.doesNotMatch(env, /^(?:SIGSTORE_|COSIGN_|TUF_|EXAMPLE_FLAG)/m);
  assert.match(env, /^HTTPS_PROXY=/m);
  assert.match(env, /^PATH=./m);
  assert.equal(env.split('\n').find((l) => l.startsWith('HOME=')), 'HOME=' + require('os').userInfo().homedir);
});
