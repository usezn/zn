'use strict';
// Edge cases of the read helpers in lib/safe-write.js: openRegularRead and readRegularBuffer.
// Invalid paths, missing files, empty and binary files, links and the descriptor that is handed back.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers/tmp');
const { openRegularRead, readRegularBuffer } = require('../lib/safe-write');

const posix = process.platform !== 'win32';

test('openRegularRead: a path that is not a string, Buffer or URL is a type error', () => {
  for (const bad of [undefined, null, {}, [], true]) {
    assert.throws(() => openRegularRead(bad), { code: 'ERR_INVALID_ARG_TYPE' }, String(bad));
    assert.throws(() => readRegularBuffer(bad), { code: 'ERR_INVALID_ARG_TYPE' }, String(bad));
  }
});

test('openRegularRead: a path with a NUL byte is refused before anything is opened', () => {
  assert.throws(() => openRegularRead('example\u0000.txt'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => readRegularBuffer('example\u0000.txt'), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('openRegularRead: an empty path and a missing file throw ENOENT', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  assert.throws(() => openRegularRead(''), { code: 'ENOENT' });
  assert.throws(() => readRegularBuffer(''), { code: 'ENOENT' });
  assert.throws(() => openRegularRead(path.join(d, 'missing.log')), { code: 'ENOENT' });
  assert.throws(() => readRegularBuffer(path.join(d, 'no-dir', 'missing.log')), { code: 'ENOENT' });
});

test('openRegularRead: a regular file gives a read-only descriptor that the caller closes', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'a.log');
  fs.writeFileSync(f, 'line one\n');
  const fd = openRegularRead(f);
  try {
    assert.equal(typeof fd, 'number');
    assert.ok(fd >= 0);
    assert.equal(fs.fstatSync(fd).size, 9);
    assert.equal(fs.readFileSync(fd, 'utf8'), 'line one\n');
    assert.throws(() => fs.writeSync(fd, 'more'), { code: 'EBADF' });
  } finally {
    fs.closeSync(fd);
  }
  assert.equal(fs.readFileSync(f, 'utf8'), 'line one\n');
});

test('openRegularRead: the folder error has the EISDIR code and a plain message', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  assert.throws(() => openRegularRead(d), (e) => e.code === 'EISDIR' && e.message === 'is a directory');
});

test('openRegularRead and readRegularBuffer: a Buffer path and a file URL are accepted', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'b.txt');
  fs.writeFileSync(f, 'example');
  const fd = openRegularRead(Buffer.from(f));
  fs.closeSync(fd);
  assert.equal(readRegularBuffer(Buffer.from(f)).toString(), 'example');
  assert.equal(readRegularBuffer(pathToFileURL(f)).toString(), 'example');
});

test('readRegularBuffer: an empty file gives an empty Buffer', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'empty.log');
  fs.writeFileSync(f, '');
  const buf = readRegularBuffer(f);
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.length, 0);
});

test('readRegularBuffer: bytes come back unchanged, including invalid UTF-8 and NUL', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'bin.dat');
  const bytes = Buffer.from([0x00, 0xff, 0xfe, 0xc3, 0x28, 0x0a, 0xe2, 0x82, 0xac]);
  fs.writeFileSync(f, bytes);
  assert.deepEqual(readRegularBuffer(f), bytes);
});

test('readRegularBuffer: a file larger than one read chunk is read whole', (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'big.log');
  const big = Buffer.alloc(256 * 1024 + 1, 0x61);
  fs.writeFileSync(f, big);
  const out = readRegularBuffer(f);
  assert.equal(out.length, big.length);
  assert.ok(out.equals(big));
});

test('readRegularBuffer: a trailing slash after a file name is ENOTDIR', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'c.txt');
  fs.writeFileSync(f, 'x');
  assert.throws(() => openRegularRead(f + '/'), { code: 'ENOTDIR' });
  assert.throws(() => readRegularBuffer(f + '/'), { code: 'ENOTDIR' });
});

test('openRegularRead: a link to a folder is refused, a dangling link is ENOENT', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-swedge-');
  fs.mkdirSync(path.join(d, 'sub'));
  fs.symlinkSync(path.join(d, 'sub'), path.join(d, 'to-dir'));
  fs.symlinkSync(path.join(d, 'gone.txt'), path.join(d, 'dangling'));
  assert.throws(() => openRegularRead(path.join(d, 'to-dir')), { code: 'EISDIR' });
  assert.throws(() => readRegularBuffer(path.join(d, 'to-dir')), { code: 'EISDIR' });
  assert.throws(() => openRegularRead(path.join(d, 'dangling')), { code: 'ENOENT' });
  assert.throws(() => readRegularBuffer(path.join(d, 'dangling')), { code: 'ENOENT' });
});

test('openRegularRead: a file without read permission is EACCES', { skip: !posix || (process.getuid && process.getuid() === 0) }, (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'locked.log');
  fs.writeFileSync(f, 'x');
  fs.chmodSync(f, 0o200);
  assert.throws(() => openRegularRead(f), { code: 'EACCES' });
  assert.throws(() => readRegularBuffer(f), { code: 'EACCES' });
});

test('readRegularBuffer: repeated reads do not leave descriptors open', { skip: process.platform !== 'linux' }, (t) => {
  const d = tempDir(t, 'zn-swedge-');
  const f = path.join(d, 'd.txt');
  fs.writeFileSync(f, 'x');
  const count = () => fs.readdirSync('/proc/self/fd').length;
  const before = count();
  for (let i = 0; i < 50; i++) {
    readRegularBuffer(f);
    assert.throws(() => readRegularBuffer(d), { code: 'EISDIR' });
  }
  assert.equal(count(), before);
});

test('appendLineSafe: a pipe that has a reader opens, then is refused as not a regular file and gets nothing', { skip: !posix }, (t) => {
  const dir = tempDir(t, 'zn-safe-write-');
  const fifo = path.join(dir, 'evidence.jsonl');
  try { require('child_process').execFileSync('mkfifo', [fifo]); } catch (e) { t.skip('mkfifo is not available: ' + e.code); return; }
  // With a reader the non-blocking open for writing succeeds, so only the check of the opened descriptor can refuse it.
  const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  t.after(() => { try { fs.closeSync(reader); } catch (_) { /* closed */ } });
  assert.throws(() => require("../lib/safe-write").appendLineSafe(fifo, 'line\n'), (e) => e.code === 'ENOTREG');
  const buf = Buffer.alloc(16);
  let got = 0;
  try { got = fs.readSync(reader, buf, 0, buf.length, null); } catch (e) { assert.equal(e.code, 'EAGAIN'); }
  assert.equal(got, 0, 'nothing was written to the pipe');
});

test('appendLineSafe: a file owned by another account is refused (EFOREIGN) and left as it was', { skip: !posix || typeof process.getuid !== 'function' }, (t) => {
  const dir = tempDir(t, 'zn-safe-write-');
  const file = path.join(dir, 'evidence.jsonl');
  fs.writeFileSync(file, 'old\n', { mode: 0o600 });
  // chown needs root, so the current account is made to look like another one instead.
  const realGetuid = process.getuid;
  const owner = fs.statSync(file).uid;
  process.getuid = () => owner + 1;
  t.after(() => { process.getuid = realGetuid; });
  assert.throws(() => require("../lib/safe-write").appendLineSafe(file, 'new\n'), (e) => e.code === 'EFOREIGN' && /belongs to another user/.test(e.message));
  process.getuid = realGetuid;
  assert.equal(fs.readFileSync(file, 'utf8'), 'old\n');
  // The same file, owned by the account that writes, takes the line.
  require("../lib/safe-write").appendLineSafe(file, 'new\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'old\nnew\n');
});
