'use strict';
// Edge cases of packStoppedMessage and privateWorkDir in lib/evidence_pack.js: odd error objects,
// the one-hour boundary for stale copies, entries that are not plain folders, and a work folder
// that is not a folder. Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { packStoppedMessage, privateWorkDir } = require('../lib/evidence_pack');

const POSIX = process.platform !== 'win32';
const HOUR = 60 * 60 * 1000;
const OUT = path.join('example', 'pack-out');

function tempLog(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-pack-edges-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, log: path.join(dir, 'evidence.jsonl'), work: path.join(dir, 'tmp') };
}

// packStoppedMessage

test('packStoppedMessage: packStarted true says the folder is incomplete', () => {
  const err = Object.assign(new Error('disk full'), { packStarted: true });
  assert.equal(packStoppedMessage(err, OUT), `zn-gate: the pack stopped. disk full. ${OUT} is incomplete: do not use it.`);
});

test('packStoppedMessage: packStarted false or missing says the folder was not written', () => {
  const expected = `zn-gate: the pack stopped. bad log. ${OUT} was not written.`;
  assert.equal(packStoppedMessage(Object.assign(new Error('bad log'), { packStarted: false }), OUT), expected);
  assert.equal(packStoppedMessage(new Error('bad log'), OUT), expected);
});

test('packStoppedMessage: only the boolean true counts as started', () => {
  for (const value of [1, 'true', 'yes', {}, [], null, undefined]) {
    const text = packStoppedMessage({ message: 'x', packStarted: value }, OUT);
    assert.ok(text.endsWith(`${OUT} was not written.`), `${String(value)}: ${text}`);
  }
});

test('packStoppedMessage: a plain object with a message works like an Error', () => {
  assert.equal(packStoppedMessage({ message: 'stopped', packStarted: true }, OUT),
    `zn-gate: the pack stopped. stopped. ${OUT} is incomplete: do not use it.`);
});

test('packStoppedMessage: an empty or missing message and a missing folder are written as they are', () => {
  assert.equal(packStoppedMessage(new Error(''), OUT), `zn-gate: the pack stopped. . ${OUT} was not written.`);
  assert.equal(packStoppedMessage({}, OUT), `zn-gate: the pack stopped. undefined. ${OUT} was not written.`);
  assert.equal(packStoppedMessage(new Error('x'), undefined), 'zn-gate: the pack stopped. x. undefined was not written.');
  assert.equal(packStoppedMessage(new Error('x'), ''), 'zn-gate: the pack stopped. x.  was not written.');
});

test('packStoppedMessage: a message with dots or newlines is not changed', () => {
  const msg = 'line one.\nline two...';
  assert.equal(packStoppedMessage(new Error(msg), OUT), `zn-gate: the pack stopped. ${msg}. ${OUT} was not written.`);
});

test('packStoppedMessage: a null or missing error throws a TypeError', () => {
  assert.throws(() => packStoppedMessage(null, OUT), TypeError);
  assert.throws(() => packStoppedMessage(undefined, OUT), TypeError);
});

// privateWorkDir

test('privateWorkDir: creates the tmp folder when missing; the log file does not have to exist', (t) => {
  const s = tempLog(t);
  assert.equal(fs.existsSync(s.log), false);
  const made = privateWorkDir(s.log);
  assert.equal(path.dirname(made), s.work);
  assert.match(path.basename(made), /^pack-.+/);
  assert.ok(fs.statSync(made).isDirectory());
  if (POSIX) assert.equal(fs.statSync(s.work).mode & 0o777, 0o700);
});

test('privateWorkDir: a relative log path is resolved from the current folder', (t) => {
  const s = tempLog(t);
  const rel = path.relative(process.cwd(), s.log);
  const made = privateWorkDir(rel);
  assert.ok(path.isAbsolute(made));
  assert.equal(path.dirname(made), s.work);
});

test('privateWorkDir: each call returns a new, empty folder', (t) => {
  const s = tempLog(t);
  const a = privateWorkDir(s.log);
  const b = privateWorkDir(s.log);
  assert.notEqual(a, b);
  assert.deepEqual(fs.readdirSync(a), []);
  assert.deepEqual(fs.readdirSync(b), []);
});

test('privateWorkDir: a copy exactly one hour old is kept, one millisecond older is removed', (t) => {
  const s = tempLog(t);
  fs.mkdirSync(s.work);
  const copy = path.join(s.work, 'pack-boundary');
  fs.mkdirSync(copy);
  const when = new Date(Date.now() - 3 * HOUR);
  fs.utimesSync(copy, when, when);
  const mtime = fs.statSync(copy).mtimeMs;

  privateWorkDir(s.log, mtime + HOUR);
  assert.equal(fs.existsSync(copy), true, 'not older than the cutoff');

  privateWorkDir(s.log, mtime + HOUR + 1);
  assert.equal(fs.existsSync(copy), false, 'older than the cutoff');
});

test('privateWorkDir: without now, the current time is used', (t) => {
  const s = tempLog(t);
  fs.mkdirSync(s.work);
  const old = path.join(s.work, 'pack-old');
  const recent = path.join(s.work, 'pack-recent');
  fs.mkdirSync(old);
  fs.mkdirSync(recent);
  const twoHours = new Date(Date.now() - 2 * HOUR);
  fs.utimesSync(old, twoHours, twoHours);
  privateWorkDir(s.log);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(recent), true);
});

test('privateWorkDir: a now far in the future removes every earlier pack-* folder but not the new one', (t) => {
  const s = tempLog(t);
  fs.mkdirSync(s.work);
  const first = path.join(s.work, 'pack-first');
  fs.mkdirSync(first);
  const made = privateWorkDir(s.log, Date.now() + 10 * HOUR);
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.existsSync(made), true);
});

test('privateWorkDir: old pack-* entries that are files, and names that only contain "pack-", are kept', (t) => {
  const s = tempLog(t);
  fs.mkdirSync(s.work);
  const file = path.join(s.work, 'pack-file');
  const inside = path.join(s.work, 'old-pack-dir');
  const upper = path.join(s.work, 'PACK-upper');
  fs.writeFileSync(file, 'x');
  fs.mkdirSync(inside);
  fs.mkdirSync(upper);
  const old = new Date(Date.now() - 5 * HOUR);
  for (const p of [file, inside, upper]) fs.utimesSync(p, old, old);
  privateWorkDir(s.log);
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.existsSync(inside), true);
  assert.equal(fs.existsSync(upper), true);
});

test('privateWorkDir: an old pack-* link to a folder is kept, and so is its target', { skip: !POSIX && 'POSIX only: checks folder modes 0700 and symbolic links in the pack folder' }, (t) => {
  const s = tempLog(t);
  fs.mkdirSync(s.work);
  const target = path.join(s.dir, 'elsewhere');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'x');
  const link = path.join(s.work, 'pack-link');
  fs.symlinkSync(target, link);
  privateWorkDir(s.log, Date.now() + 10 * HOUR);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(target, 'keep.txt')), true);
});

test('privateWorkDir: an existing tmp folder open to others is set back to 0700', { skip: !POSIX && 'POSIX only: checks folder modes 0700 and symbolic links in the pack folder' }, (t) => {
  const s = tempLog(t);
  fs.mkdirSync(s.work);
  fs.chmodSync(s.work, 0o755);
  privateWorkDir(s.log);
  assert.equal(fs.statSync(s.work).mode & 0o777, 0o700);
});

test('privateWorkDir: a file where the tmp folder should be throws and creates nothing', (t) => {
  const s = tempLog(t);
  fs.writeFileSync(s.work, 'not a folder');
  assert.throws(() => privateWorkDir(s.log));
  assert.equal(fs.statSync(s.work).isFile(), true);
  assert.equal(fs.readFileSync(s.work, 'utf8'), 'not a folder');
});

test('privateWorkDir: a tmp link to a folder is refused with "not a folder"', { skip: !POSIX && 'POSIX only: checks folder modes 0700 and symbolic links in the pack folder' }, (t) => {
  const s = tempLog(t);
  const target = path.join(s.dir, 'real');
  fs.mkdirSync(target);
  fs.symlinkSync(target, s.work);
  assert.throws(() => privateWorkDir(s.log), (e) => e.message === 'not a folder: ' + s.work);
  assert.deepEqual(fs.readdirSync(target), []);
});
