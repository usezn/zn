'use strict';

// Inputs that must never end as "verified" in the signed-instruction check (lib/instruction-signatures.js): a truncated
// or emptied file, a signature made with another key, an older signature put back on newer content, a file that changes
// while it is being verified, an unreadable file, a file at and over the size limit, and CRLF line ends. cosign is not
// needed: a small stand-in program accepts a signature file only when it holds the hash of the file and the text of the
// key, which is what the real verifier decides. All data and keys here are made up by the test.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const sig = require('../lib/instruction-signatures');

const posix = process.platform !== 'win32';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const MIB = 1024 * 1024;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Accepts `--signature S --key K -- FILE` only when S holds "<sha256 of FILE> <text of K>". Anything else exits 1.
// With ZN_TEST_SWAP set, it first overwrites FILE with that text (a file changed while it is being verified).
function standInVerifier(dir) {
  const bin = path.join(dir, 'verifier');
  fs.writeFileSync(bin, [
    '#!' + process.execPath,
    "const fs = require('fs'), crypto = require('crypto');",
    'const a = process.argv.slice(2);',
    "const at = (f) => a[a.indexOf(f) + 1];",
    'const file = a[a.length - 1];',
    "const swap = process.env.ZN_TEST_SWAP;",
    "const before = fs.readFileSync(file);",
    "if (swap) fs.writeFileSync(file, swap);",
    "const [h, k] = fs.readFileSync(at('--signature'), 'utf8').trim().split(' ');",
    "const key = fs.readFileSync(at('--key'), 'utf8').trim();",
    "const got = crypto.createHash('sha256').update(before).digest('hex');",
    'process.exit(h === got && k === key ? 0 : 1);',
  ].join('\n') + '\n', { mode: 0o755 });
  return bin;
}

// A project folder with an instruction file signed over `content` by a key whose text is `keyText`.
function signed(t, content, keyText = 'test-key-one') {
  const dir = tempDir(t, 'zn-sig-fc-');
  const key = path.join(dir, 'signer.pub');
  fs.writeFileSync(key, keyText + '\n');
  const file = path.join(dir, 'CLAUDE.md');
  fs.writeFileSync(file, content);
  fs.writeFileSync(file + '.sig', sha(content) + ' ' + keyText + '\n');
  const settings = { on: true, key, identity: null, issuer: null, offline: false, cosign: null };
  const tool = standInVerifier(dir);
  const run = (seen = []) => sig.check([file], settings, seen, { localOnly: false, tool, projectDir: dir });
  return { dir, key, file, settings, tool, run };
}

const notVerified = (r) => r.warnings.some((w) => /CLAUDE\.md is not verified: its signature does not verify/.test(w));

test('control: a file whose signature matches its content and key gives no warning', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules.\n');
  assert.deepEqual(s.run().warnings, []);
});

test('a signed file cut short after signing is not verified', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules, line one.\nExample rules, line two.\n');
  fs.writeFileSync(s.file, 'Example rules, line one.\nExample ru');
  assert.ok(notVerified(s.run()), 'truncated content must not verify');
});

test('a signed file that is emptied is not verified; an emptied unsigned file is a change', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules.\n');
  fs.writeFileSync(s.file, '');
  assert.ok(notVerified(s.run()), 'an empty file must not verify against a signature of the old content');
  // unsigned: the baseline holds the old content, an empty file differs from it
  const d = tempDir(t, 'zn-sig-fc-');
  const file = path.join(d, 'AGENTS.md');
  fs.writeFileSync(file, 'Example rules.\n');
  const settings = { on: true, key: null, identity: null, issuer: null, offline: false, cosign: null };
  const first = sig.check([file], settings, [], { localOnly: false, tool: null });
  assert.deepEqual(first.warnings, []);
  fs.writeFileSync(file, '');
  const second = sig.check([file], settings, first.seen, { localOnly: false, tool: null });
  assert.equal(second.warnings.length, 1);
  assert.match(second.warnings[0], /AGENTS\.md changed since zn last checked it and has no signature/);
  // and an empty file that gets content is a change too
  fs.writeFileSync(file, 'Example rules.\n');
  const third = sig.check([file], settings, second.seen, { localOnly: false, tool: null });
  assert.equal(third.warnings.length, 1);
});

test('a signature made with another key is not verified', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules.\n', 'test-key-one');
  fs.writeFileSync(s.key, 'test-key-two\n');
  assert.ok(notVerified(s.run()), 'a different public key must not verify');
});

test('an older signature put back on newer content is not verified', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules, version one.\n');
  const oldSig = fs.readFileSync(s.file + '.sig');
  fs.writeFileSync(s.file, 'Example rules, version two.\n');
  fs.writeFileSync(s.file + '.sig', oldSig); // the replayed, once valid signature
  assert.ok(notVerified(s.run()));
  // control: re-signing the new content makes it verify
  fs.writeFileSync(s.file + '.sig', sha('Example rules, version two.\n') + ' test-key-one\n');
  assert.deepEqual(s.run().warnings, []);
});

test('CRLF line ends are different bytes: a signature over LF does not verify, and the switch is a change', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules.\nSecond line.\n');
  fs.writeFileSync(s.file, 'Example rules.\r\nSecond line.\r\n');
  assert.ok(notVerified(s.run()));
  // unsigned: only the line ends changed
  const d = tempDir(t, 'zn-sig-fc-');
  const file = path.join(d, 'AGENTS.md');
  fs.writeFileSync(file, 'Example rules.\nSecond line.\n');
  const settings = { on: true, key: null, identity: null, issuer: null, offline: false, cosign: null };
  const first = sig.check([file], settings, [], { localOnly: false, tool: null });
  fs.writeFileSync(file, 'Example rules.\r\nSecond line.\r\n');
  const second = sig.check([file], settings, first.seen, { localOnly: false, tool: null });
  assert.equal(second.warnings.length, 1);
  assert.match(second.warnings[0], /changed since zn last checked it/);
});

test('size limit: exactly 1 MiB is checked, one byte more is reported as not verified', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const at = signed(t, 'a'.repeat(MIB));
  assert.deepEqual(at.run().warnings, []);
  const over = signed(t, 'a'.repeat(MIB + 1));
  const r = over.run();
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /CLAUDE\.md is not verified: it is larger than 1 MiB/);
  assert.deepEqual(r.seen, [], 'a file that was not checked leaves the baseline as it was');
});

test('a file that changes while it is verified: the warning stands and the change is seen on the next run', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules.\n');
  // the stand-in rewrites the file, then judges the content it read before: a signature of other bytes fails
  fs.writeFileSync(s.file + '.sig', sha('Other bytes.\n') + ' test-key-one\n');
  process.env.ZN_TEST_SWAP = 'Swapped in after the check started.\n';
  let first;
  try {
    first = s.run();
  } finally {
    delete process.env.ZN_TEST_SWAP;
  }
  assert.ok(notVerified(first));
  // a signature that was not verified leaves no content recorded as known, so the file is reported once the signature is gone
  fs.rmSync(s.file + '.sig');
  const second = s.run(first.seen);
  assert.equal(second.warnings.length, 1);
  assert.match(second.warnings[0], /CLAUDE\.md had a signature zn could not verify, and now has no signature/);
});

// A signed file that cannot be read must be reported, not skipped.
test('a signed file that cannot be read is reported as not verified', {
  skip: (!posix && 'the fake cosign is a shell script') || (isRoot && 'root reads every file'),
}, (t) => {
  const s = signed(t, 'Example rules.\n');
  fs.chmodSync(s.file, 0o000);
  t.after(() => { try { fs.chmodSync(s.file, 0o644); } catch (_) { /* the folder is already removed */ } });
  const r = s.run();
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /CLAUDE\.md is not verified: it has a signature but the file could not be read for verification/);
  assert.deepEqual(r.seen, [], 'a file that was not read leaves the baseline as it was');
  assert.doesNotMatch(r.warnings[0], /EACCES|permission denied/i, 'no raw error text');
});

// The same for an I/O error while reading (the file is there, the read fails).
test('a signed file whose read fails with an I/O error is reported as not verified', { skip: !posix && 'the fake cosign is a shell script' }, (t) => {
  const s = signed(t, 'Example rules.\n');
  const real = fs.readFileSync;
  fs.readFileSync = function (f, ...rest) {
    if (f === s.file) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
    return real.call(this, f, ...rest);
  };
  t.after(() => { fs.readFileSync = real; });
  const r = s.run();
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /CLAUDE\.md is not verified: it has a signature but the file could not be read/);
  assert.doesNotMatch(r.warnings[0], /EIO/);
  assert.deepEqual(r.seen, []);
});

test('an unreadable file with no signature stays quiet, and a missing file is skipped as before', { skip: (!posix && 'the fake cosign is a shell script') || (isRoot && 'root reads every file') }, (t) => {
  const d = tempDir(t, 'zn-sig-fc-');
  const file = path.join(d, 'AGENTS.md');
  fs.writeFileSync(file, 'Example rules.\n');
  fs.chmodSync(file, 0o000);
  t.after(() => { try { fs.chmodSync(file, 0o644); } catch (_) { /* the folder is already removed */ } });
  const settings = { on: true, key: null, identity: null, issuer: null, offline: false, cosign: null };
  assert.deepEqual(sig.check([file], settings, [], { localOnly: false, tool: null }).warnings, []);
  const gone = path.join(d, 'GONE.md');
  fs.writeFileSync(gone + '.sig', 'x\n'); // a signature left behind, the file itself is gone
  assert.deepEqual(sig.check([gone], settings, [], { localOnly: false, tool: null }).warnings, []);
});
