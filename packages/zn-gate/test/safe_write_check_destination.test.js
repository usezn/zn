'use strict';
// checkDestination(file) accepts a write destination that is absent or a regular file, and refuses anything else:
// a link (ELINK) or an entry that is not a regular file, such as a directory (ENOTREG).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkDestination } = require('../lib/safe-write');

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-check-destination-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a path inside a missing folder is accepted', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'missing-folder', 'state.json');
  assert.equal(checkDestination(file), undefined);
  assert.equal(fs.existsSync(path.join(dir, 'missing-folder')), false, 'nothing was created');
});

test('an existing directory is refused with ENOTREG', (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'a-folder');
  fs.mkdirSync(target);
  assert.throws(() => checkDestination(target), (e) => {
    assert.equal(e.code, 'ENOTREG');
    assert.ok(e.message.includes(target), 'the message names the path');
    assert.match(e.message, /is not a regular file/);
    return true;
  });
  assert.ok(fs.statSync(target).isDirectory(), 'the directory is left alone');
});

test('an existing regular file is accepted', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{"example":true}\n');
  assert.equal(checkDestination(file), undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"example":true}\n', 'the file is not changed');
});

test('a symbolic link is refused with ELINK', { skip: process.platform === 'win32' ? 'symbolic links need extra rights on Windows' : false }, (t) => {
  const dir = tempDir(t);
  const real = path.join(dir, 'real.json');
  fs.writeFileSync(real, 'ORIGINAL\n');
  const link = path.join(dir, 'state.json');
  fs.symlinkSync(real, link);
  assert.throws(() => checkDestination(link), (e) => {
    assert.equal(e.code, 'ELINK');
    assert.ok(e.message.includes(link), 'the message names the path');
    assert.match(e.message, /is a link/);
    return true;
  });
  assert.equal(fs.readFileSync(real, 'utf8'), 'ORIGINAL\n', 'the link target is not changed');
});
