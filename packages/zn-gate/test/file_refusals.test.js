'use strict';
// Refusal branches of the shared file helpers (lib/safe-write.js, lib/read-regular.js) and of auto-allow's call check:
// a link, a pipe, a hard link or a folder is never read or written, and a malformed call is never auto-allowed.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const sw = require('../lib/safe-write');
const { readRegularText } = require('../lib/read-regular');
const autoAllow = require('../lib/hooks/auto-allow');

const posix = process.platform !== 'win32';

function mkfifo(t, file) {
  const r = spawnSync('mkfifo', [file]);
  if (r.status !== 0) { t.skip('mkfifo is not available'); return false; }
  return true;
}

test('read-regular: a regular file is read, a folder and a missing file throw, a pipe is never opened', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-readreg-');
  fs.writeFileSync(path.join(d, 'a.txt'), 'hello');
  assert.equal(readRegularText(path.join(d, 'a.txt')), 'hello');
  assert.throws(() => readRegularText(path.join(d, 'missing')), { code: 'ENOENT' });
  assert.throws(() => readRegularText(d), { code: 'ENOTREG' });
  const fifo = path.join(d, 'pipe');
  if (!mkfifo(t, fifo)) return;
  // no writer: a plain open would block for ever; this must throw at once
  assert.throws(() => readRegularText(fifo), { code: 'ENOTREG' });
});

test('safe-write: openRegularRead and readRegularBuffer refuse a folder and a pipe', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  assert.throws(() => sw.readRegularBuffer(d), { code: 'EISDIR' });
  const fifo = path.join(d, 'pipe');
  if (!mkfifo(t, fifo)) return;
  assert.throws(() => sw.openRegularRead(fifo), { code: 'ENOTREG' });
  assert.throws(() => sw.readRegularText(fifo), { code: 'ENOTREG' });
  fs.writeFileSync(path.join(d, 'f'), 'text');
  assert.equal(sw.readRegularText(path.join(d, 'f')), 'text');
  // a link to a regular file is still read (a relocated log is fine)
  fs.symlinkSync(path.join(d, 'f'), path.join(d, 'l'));
  assert.equal(sw.readRegularText(path.join(d, 'l')), 'text');
});

test('safe-write: errText gives the sentence for our codes and the system code for any other', () => {
  assert.equal(sw.errText(Object.assign(new Error('plain sentence'), { code: 'ELINK' })), 'plain sentence');
  assert.equal(sw.errText(Object.assign(new Error('x'), { code: 'ENOTREG' })), 'x');
  assert.equal(sw.errText(Object.assign(new Error('x'), { code: 'EFOREIGN' })), 'x');
  assert.equal(sw.errText(Object.assign(new Error('x'), { code: 'EACCES' })), 'EACCES');
  assert.equal(sw.errText(new Error('only a message')), 'only a message');
  assert.equal(sw.errText('text'), 'text');
  assert.equal(sw.errText(null), 'null');
});

test('safe-write: writeFileAtomic refuses a link and a folder at the destination and leaves the target alone', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  fs.writeFileSync(path.join(d, 'victim'), 'keep');
  fs.symlinkSync(path.join(d, 'victim'), path.join(d, 'link'));
  assert.throws(() => sw.writeFileAtomic(path.join(d, 'link'), 'new'), { code: 'ELINK' });
  assert.equal(fs.readFileSync(path.join(d, 'victim'), 'utf8'), 'keep');
  fs.mkdirSync(path.join(d, 'dir'));
  assert.throws(() => sw.writeFileAtomic(path.join(d, 'dir'), 'new'), { code: 'ENOTREG' });
  assert.deepEqual(fs.readdirSync(d).filter((n) => n.endsWith('.zn-tmp')), [], 'no temporary file is left behind');
});

test('safe-write: writeFileAtomic with replaceSpecial replaces the link itself, never what it points to', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  fs.writeFileSync(path.join(d, 'victim'), 'keep');
  fs.symlinkSync(path.join(d, 'victim'), path.join(d, 'link'));
  sw.writeFileAtomic(path.join(d, 'link'), 'new', { replaceSpecial: true });
  assert.equal(fs.readFileSync(path.join(d, 'victim'), 'utf8'), 'keep');
  assert.equal(fs.lstatSync(path.join(d, 'link')).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(d, 'link'), 'utf8'), 'new');
});

test('safe-write: writeFileAtomic keeps the other file of a hard link intact, uses mode 0600 by default and removes its temp file on failure', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  fs.writeFileSync(path.join(d, 'a'), 'keep');
  fs.linkSync(path.join(d, 'a'), path.join(d, 'b'));
  sw.writeFileAtomic(path.join(d, 'b'), 'new');
  assert.equal(fs.readFileSync(path.join(d, 'a'), 'utf8'), 'keep');
  assert.equal(fs.statSync(path.join(d, 'b')).mode & 0o777, 0o600);
  // the folder of the target does not exist: the open fails and nothing is left
  assert.throws(() => sw.writeFileAtomic(path.join(d, 'nodir', 'x'), 'y'), { code: 'ENOENT' });
});

test('safe-write: appendLineSafe refuses a link, a pipe, a folder and a hard link, writing nothing', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  fs.writeFileSync(path.join(d, 'victim'), 'keep\n');
  fs.symlinkSync(path.join(d, 'victim'), path.join(d, 'link'));
  assert.throws(() => sw.appendLineSafe(path.join(d, 'link'), 'x\n'), { code: 'ELINK' });
  assert.equal(fs.readFileSync(path.join(d, 'victim'), 'utf8'), 'keep\n');
  // a link to nothing is a link too (O_NOFOLLOW + O_CREAT)
  fs.symlinkSync(path.join(d, 'not-there'), path.join(d, 'dangling'));
  assert.throws(() => sw.appendLineSafe(path.join(d, 'dangling'), 'x\n'), { code: 'ELINK' });
  assert.equal(fs.existsSync(path.join(d, 'not-there')), false, 'a dangling link is not written through');
  fs.mkdirSync(path.join(d, 'dir'));
  assert.throws(() => sw.appendLineSafe(path.join(d, 'dir'), 'x\n'), { code: 'EISDIR' });
  fs.linkSync(path.join(d, 'victim'), path.join(d, 'second-name'));
  assert.throws(() => sw.appendLineSafe(path.join(d, 'second-name'), 'x\n'), { code: 'ELINK' });
  assert.equal(fs.readFileSync(path.join(d, 'victim'), 'utf8'), 'keep\n');
  const fifo = path.join(d, 'pipe');
  if (!mkfifo(t, fifo)) return;
  assert.throws(() => sw.appendLineSafe(fifo, 'x\n'), { code: 'ENOTREG' });
});

test('safe-write: appendLineSafe creates a new file with 0600 and appends to it', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  const f = path.join(d, 'log');
  sw.appendLineSafe(f, 'one\n');
  sw.appendLineSafe(f, 'two\n');
  assert.equal(fs.readFileSync(f, 'utf8'), 'one\ntwo\n');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});

test('safe-write: appendLineSafe refuses a file of another user, writing nothing, and says so in plain words', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-safew-');
  const f = path.join(d, 'log');
  fs.writeFileSync(f, 'keep\n');
  // Stub the owner seam: the file is owned by the current user, but the current user is reported as someone else.
  // No second account, no chown and no root are needed.
  const realGetuid = process.getuid;
  process.getuid = () => realGetuid() + 1;
  try {
    let err;
    try { sw.appendLineSafe(f, 'x\n'); } catch (e) { err = e; }
    assert.ok(err, 'the append must be refused');
    assert.equal(err.code, 'EFOREIGN');
    assert.equal(err.message, `${f} belongs to another user, so zn-gate did not write it.`);
    assert.equal(fs.readFileSync(f, 'utf8'), 'keep\n', 'nothing is written');
  } finally {
    process.getuid = realGetuid;
  }
  // Control: with the real owner the same file is appended to, so the refusal above came from the stub alone.
  sw.appendLineSafe(f, 'two\n');
  assert.equal(fs.readFileSync(f, 'utf8'), 'keep\ntwo\n');
});


test('auto-allow: option forms outside the per-program list are not auto-allowed', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-autoallow-');
  fs.writeFileSync(path.join(d, 'a.txt'), 'x\ny\n');
  const ok = (c) => autoAllow.isReadOnlyCommand(c, d);
  assert.equal(ok('/bin/cat a.txt'), true);
  assert.equal(ok('/usr/bin/head --lines=5 a.txt'), true);
  assert.equal(ok('/usr/bin/head -n 5 a.txt'), true);
  assert.equal(ok('/usr/bin/head -5 a.txt'), true);
  // an option value that is not a plain number, a long option with a value that takes none, `--` and `-` are refused
  assert.equal(ok('/usr/bin/head --lines=/etc/passwd a.txt'), false);
  assert.equal(ok('/usr/bin/head --lines=5x a.txt'), false);
  assert.equal(ok('/bin/cat --number=1 a.txt'), false);
  assert.equal(ok('/bin/cat -- a.txt'), false);
  assert.equal(ok('/bin/cat - a.txt'), false);
  assert.equal(ok('/usr/bin/head -n a.txt'), false);
  assert.equal(ok('/usr/bin/head -nfoo a.txt'), false);
  assert.equal(ok('/bin/cat --follow a.txt'), false);
  // no file name for a program that would read standard input
  assert.equal(ok('/bin/cat'), false);
});

test('auto-allow: a path that leads out of the project, a hidden or secret name and a folder operand are refused', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-autoallow-');
  const outside = tempDir(t, 'zn-autoallow-out-');
  fs.writeFileSync(path.join(outside, 'o.txt'), 'x');
  fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  fs.symlinkSync(path.join(outside, 'o.txt'), path.join(d, 'escape.txt'));
  fs.mkdirSync(path.join(d, 'sub'));
  fs.writeFileSync(path.join(d, '.hidden'), 'x');
  fs.symlinkSync(path.join(d, '.hidden'), path.join(d, 'plain-name'));
  const ok = (c) => autoAllow.isReadOnlyCommand(c, d);
  assert.equal(ok('/bin/cat escape.txt'), false, 'a symlink to a file outside the project');
  assert.equal(ok('/bin/cat sub'), false, 'cat of a folder');
  assert.equal(ok('/bin/ls sub'), true, 'ls of a folder is fine');
  assert.equal(ok('/bin/cat plain-name'), false, 'a harmless name that resolves to a hidden file');
  assert.equal(ok('/bin/cat .hidden'), false);
  assert.equal(ok('/bin/cat ../a.txt'), false);
  assert.equal(ok('/bin/cat /etc/hostname'), false);
  assert.equal(ok('/bin/cat missing.txt'), true, 'a missing file only fails');
  // the project folder itself cannot be resolved
  assert.equal(autoAllow.isReadOnlyCommand('/bin/cat a.txt', path.join(d, 'gone')), false);
});

test('auto-allow: words that are not plain are refused', () => {
  assert.equal(autoAllow.wordsOf('/bin/cat a.txt; rm x'), null);
  assert.equal(autoAllow.wordsOf('/bin/cat a.txt | wc'), null);
  assert.equal(autoAllow.wordsOf('/bin/cat $(x)'), null);
  assert.equal(autoAllow.wordsOf('/bin/cat *.txt'), null);
  assert.equal(autoAllow.wordsOf('/bin/cat "a$HOME"'), null);
  assert.equal(autoAllow.wordsOf('x '.repeat(41)), null);
  assert.equal(autoAllow.wordsOf('a'.repeat(2001)), null);
  assert.equal(autoAllow.wordsOf(''), null);
  assert.equal(autoAllow.wordsOf(42), null);
  assert.deepEqual(autoAllow.wordsOf("/bin/echo 'a b'"), ["/bin/echo", "'a b'"]);
});

test('auto-allow: isSafeCall refuses extra fields, background runs, a missing cwd and a throwing event', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-autoallow-');
  fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  const call = (over, input) => Object.assign({
    tool: 'bash', toolName: 'Bash', input: { command: '/bin/cat a.txt' }, cwd: d,
    raw: { tool_input: Object.assign({ command: '/bin/cat a.txt' }, input) },
  }, over);
  assert.equal(autoAllow.isSafeCall(call({}, {})), true);
  assert.equal(autoAllow.isSafeCall(call({}, { dangerouslyDisableSandbox: true })), false);
  assert.equal(autoAllow.isSafeCall(call({}, { run_in_background: true })), false);
  assert.equal(autoAllow.isSafeCall(call({ cwd: '' }, {})), false);
  assert.equal(autoAllow.isSafeCall(call({ cwd: undefined }, {})), false);
  assert.equal(autoAllow.isSafeCall(call({ toolName: 'Read' }, {})), false);
  assert.equal(autoAllow.isSafeCall(call({ tool: 'write' }, {})), false);
  assert.equal(autoAllow.isSafeCall(call({ raw: { tool_input: ['x'] } }, {})), false);
  assert.equal(autoAllow.isSafeCall(call({ raw: {} }, {})), false);
  assert.equal(autoAllow.isSafeCall(null), false);
  // a getter that throws must be a "no", never an exception
  const boom = call({}, {});
  Object.defineProperty(boom, 'cwd', { get() { throw new Error('boom'); } });
  assert.equal(autoAllow.isSafeCall(boom), false);
});

test('auto-allow: a bare program name and a program inside the project folder are not trusted', { skip: !posix }, (t) => {
  const d = tempDir(t, 'zn-autoallow-');
  fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  assert.equal(autoAllow.isReadOnlyCommand('cat a.txt', d), false);
  assert.equal(autoAllow.isReadOnlyCommand('./cat a.txt', d), false);
  // the program path itself is a system path only when it names /bin or /usr/bin
  assert.equal(autoAllow.isReadOnlyCommand('/tmp/bin/cat a.txt', d), false);
  assert.equal(autoAllow.isReadOnlyCommand('/bin/sh a.txt', d), false);
});

test('auto-allow: only the literal true turns it on', () => {
  for (const v of [undefined, null, false, 'true', 1, [], { autoAllow: 'true' }, { autoAllow: 1 }, { autoAllow: false }]) {
    assert.equal(autoAllow.enabledIn(v), false, JSON.stringify(v));
  }
  assert.equal(autoAllow.enabledIn({ autoAllow: true }), true);
});
