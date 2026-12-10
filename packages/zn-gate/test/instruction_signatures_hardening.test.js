'use strict';
// The signed-instruction check with a key or signer identity set: an unsigned file is reported on first sight, a removed
// signature is reported, and on Windows a .cmd or .bat cosign is never run. The verifier is a stand-in program that always
// says yes or no; every key, identity and issuer is made up.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const sig = require('../lib/instruction-signatures');

const posix = process.platform !== 'win32';
const pick = (name) => ['/bin/' + name, '/usr/bin/' + name].find((p) => fs.existsSync(p)) || '/bin/' + name;
const TRUE_BIN = pick('true');
const IDENTITY = { on: true, key: null, identity: 'signer@example.com', issuer: 'https://issuer.example.com', offline: true, badConfig: false, configProblem: null };
const NO_KEY = { on: true, key: null, identity: null, issuer: null, offline: true, badConfig: false, configProblem: null };
const DEPS = { tool: TRUE_BIN, localOnly: false };

function project(t) {
  const d = tempDir(t, 'zn-sig-hard-');
  const file = path.join(d, 'AGENTS.md');
  fs.writeFileSync(file, 'example rules\n');
  return { d, file };
}

test('an unsigned file is reported the first time when a signer identity is set, and only once', { skip: !posix }, (t) => {
  const { file } = project(t);
  const first = sig.check([file], IDENTITY, [], DEPS);
  assert.equal(first.warnings.length, 1);
  assert.match(first.warnings[0], /AGENTS\.md has no signature, and a public key or signer identity is set/);
  const second = sig.check([file], IDENTITY, first.seen, DEPS);
  assert.deepEqual(second.warnings, []);
});

test('an unsigned file seen for the first time stays silent when no key or identity is set', { skip: !posix }, (t) => {
  const { file } = project(t);
  assert.deepEqual(sig.check([file], NO_KEY, [], DEPS).warnings, []);
});

test('a key path counts as a key being set', { skip: !posix }, (t) => {
  const { d, file } = project(t);
  const settings = { ...NO_KEY, key: path.join(d, 'example-cosign.pub') };
  assert.equal(sig.check([file], settings, [], DEPS).warnings.length, 1);
});

test('a signature removed from a file that verified is reported once, also with the same content', { skip: !posix }, (t) => {
  const { file } = project(t);
  fs.writeFileSync(file + '.bundle', 'example bundle');
  const verified = sig.check([file], IDENTITY, [], DEPS);
  assert.deepEqual(verified.warnings, []);
  assert.ok(verified.seen.some((e) => e.endsWith(':s')), 'the verified content is marked');
  fs.unlinkSync(file + '.bundle');
  const removed = sig.check([file], IDENTITY, verified.seen, DEPS);
  assert.equal(removed.warnings.length, 1);
  assert.match(removed.warnings[0], /had a valid signature when zn last checked it and has none now/);
  assert.deepEqual(sig.check([file], IDENTITY, removed.seen, DEPS).warnings, []);
});

test('an unsigned change after a verified version is still reported as a change', { skip: !posix }, (t) => {
  const { file } = project(t);
  fs.writeFileSync(file + '.bundle', 'example bundle');
  const verified = sig.check([file], IDENTITY, [], DEPS);
  fs.unlinkSync(file + '.bundle');
  fs.writeFileSync(file, 'other example rules\n');
  const changed = sig.check([file], IDENTITY, verified.seen, DEPS);
  assert.equal(changed.warnings.length, 1);
  assert.match(changed.warnings[0], /changed since zn last checked it and has no signature/);
});

test('a seen list from an earlier version (no signed mark) keeps working', { skip: !posix }, (t) => {
  const { file } = project(t);
  const first = sig.check([file], NO_KEY, [], DEPS);
  const old = first.seen.map((e) => e.replace(/:s$/, ''));
  assert.deepEqual(sig.check([file], IDENTITY, old, DEPS).warnings, []);
});

test('Windows: cosign.exe anywhere on PATH is preferred over a .cmd earlier on PATH', (t) => {
  const d = tempDir(t, 'zn-sig-win-');
  const a = path.join(d, 'a');
  const b = path.join(d, 'b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'cosign.cmd'), '@exit 0\r\n');
  fs.writeFileSync(path.join(b, 'cosign.exe'), 'not a real program');
  const pathEnv = [a, b].join(path.delimiter);
  assert.equal(sig.findCosign(pathEnv, [], 'win32'), path.join(b, 'cosign.exe'));
  fs.unlinkSync(path.join(b, 'cosign.exe'));
  assert.equal(sig.findCosign(pathEnv, [], 'win32'), path.join(a, 'cosign.cmd'));
  // Linux and macOS look for cosign only
  assert.equal(sig.findCosign(pathEnv, [], 'linux'), null);
});

test('Windows: a .cmd or .bat cosign is not run and gets its own message', { skip: !posix }, (t) => {
  const { file } = project(t);
  fs.writeFileSync(file + '.bundle', 'example bundle');
  for (const tool of ['C:\\Tools\\cosign.cmd', 'C:\\Tools\\COSIGN.BAT']) {
    assert.equal(sig.statusOf(file, IDENTITY, { tool, platform: 'win32', localOnly: false }), 'script_tool');
  }
  // the same name on another platform is a program like any other: here the stand-in that says yes is what runs
  assert.equal(sig.statusOf(file, IDENTITY, { tool: TRUE_BIN, platform: 'win32', localOnly: false }), 'verified');
  const res = sig.check([file], IDENTITY, [], { tool: 'C:\\Tools\\cosign.cmd', platform: 'win32', localOnly: false });
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /\.cmd or \.bat script, which zn does not run/);
  assert.doesNotMatch(res.warnings[0], /does not verify/);
});
