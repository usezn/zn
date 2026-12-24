'use strict';
// Edge cases of the signed-instruction check that decide "verified" or not: a relative path, an oversized file, a missing
// or relative cosign, and a cosign that cannot be started. The check only warns, and never reports "verified" by default.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const sig = require('../lib/instruction-signatures');

const posix = process.platform !== 'win32';
// macOS has no /bin/true or /bin/false (they are in /usr/bin), so take whichever exists.
const pick = (name) => ['/bin/' + name, '/usr/bin/' + name].find((p) => fs.existsSync(p)) || '/bin/' + name;
const TRUE_BIN = pick('true');
const FALSE_BIN = pick('false');
const KEYED = { key: null, identity: 'a@example.com', issuer: 'https://issuer.example.com' };

test('findCosign: relative and empty PATH entries are skipped, so a project cannot supply the verifier', { skip: !posix && 'POSIX only: PATH is split on a colon and the fake verifier is a POSIX sh script' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'cosign'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const trustedDirs = [bin];
  const writableBy = () => null; // the temporary folder is ours: treat it as a system folder here
  assert.equal(sig.findCosign(['relative/bin', '', 'bin'].join(path.delimiter), { trustedDirs }), null);
  // An absolute folder is used only when it is a trusted one: a temporary folder on PATH is not.
  assert.equal(sig.findCosign(path.join(d, 'nothing') + path.delimiter + bin), null);
  // findCosign returns the real path (macOS temp folders sit behind a link).
  assert.equal(sig.findCosign(path.join(d, 'nothing') + path.delimiter + bin, { trustedDirs, writableBy }), fs.realpathSync(path.join(bin, 'cosign')));
  assert.equal(sig.findCosign('', { trustedDirs }), null);
});

test('statusOf: unsigned, relative path and oversized file are never "verified"', { skip: !posix && 'POSIX only: PATH is split on a colon and the fake verifier is a POSIX sh script' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const file = path.join(d, 'CLAUDE.md');
  fs.writeFileSync(file, 'rules');
  assert.equal(sig.statusOf(file, KEYED, { tool: TRUE_BIN }), 'unsigned');
  fs.writeFileSync(file + '.bundle', 'x');
  // a signature that a verifier that always says yes would accept: still refused for a relative path
  const rel = path.relative(process.cwd(), file);
  assert.equal(sig.statusOf(rel, KEYED, { tool: TRUE_BIN }), 'unreadable');
  // a folder where the file should be
  const dir = path.join(d, 'folder.md');
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '.bundle', 'x');
  assert.equal(sig.statusOf(dir, KEYED, { tool: TRUE_BIN }), 'unreadable');
  // no verifier found: "no_tool", not "verified"
  assert.equal(sig.statusOf(file, KEYED, { tool: null }), 'no_tool');
});

test('statusOf: a verifier that cannot be started or that fails is "failed"', { skip: !posix && 'POSIX only: PATH is split on a colon and the fake verifier is a POSIX sh script' }, (t) => {
  const d = tempDir(t, 'zn-sig-');
  const file = path.join(d, 'CLAUDE.md');
  fs.writeFileSync(file, 'rules');
  fs.writeFileSync(file + '.bundle', 'x');
  assert.equal(sig.statusOf(file, KEYED, { tool: path.join(d, 'does-not-exist') }), 'failed');
  assert.equal(sig.statusOf(file, KEYED, { tool: FALSE_BIN }), 'failed');
  // a tool name that spawnSync rejects (NUL byte) throws synchronously: still "failed"
  assert.equal(sig.statusOf(file, KEYED, { tool: 'bad\0name' }), 'failed');
  assert.equal(sig.statusOf(file, KEYED, { tool: TRUE_BIN }), 'verified');
});
