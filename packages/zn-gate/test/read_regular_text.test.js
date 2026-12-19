'use strict';

// readRegularText (lib/read-regular.js): a missing path and a folder fail with a clear code, and the content of a
// regular file comes back exactly as written, including an empty file and multi-byte UTF-8 text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readRegularText } = require('../lib/read-regular');
const { tempDir } = require('./helpers/tmp');

test('a missing file throws ENOENT', (t) => {
  const dir = tempDir(t, 'zn-read-regular-');
  assert.throws(() => readRegularText(path.join(dir, 'missing.json')), (e) => e.code === 'ENOENT');
});

test('a folder throws ENOTREG and names the path', (t) => {
  const dir = tempDir(t, 'zn-read-regular-');
  const sub = path.join(dir, 'folder');
  fs.mkdirSync(sub);
  assert.throws(() => readRegularText(sub), (e) => e.code === 'ENOTREG' && e.message.includes(sub));
});

test('an empty file returns an empty string', (t) => {
  const dir = tempDir(t, 'zn-read-regular-');
  const file = path.join(dir, 'empty.txt');
  fs.writeFileSync(file, '');
  assert.equal(readRegularText(file), '');
});

test('UTF-8 text with accents and emoji reads back unchanged', (t) => {
  const dir = tempDir(t, 'zn-read-regular-');
  const file = path.join(dir, 'notes.txt');
  const text = 'Café crème, naïve façade, Ångström\nüber straße 🚀🔒✨ 👩‍💻\n';
  fs.writeFileSync(file, text, 'utf8');
  assert.equal(readRegularText(file), text);
});

test('a file swapped for a pipe after the first check is refused once opened (ENOTREG), without blocking', { skip: process.platform === 'win32' ? 'no named pipes as files on Windows' : false }, (t) => {
  const dir = tempDir(t, 'zn-read-regular-');
  const fifo = path.join(dir, 'config.json');
  try { require('child_process').execFileSync('mkfifo', [fifo]); } catch (e) { t.skip('mkfifo is not available: ' + e.code); return; }
  // The first check sees a regular file (the state before the swap); the descriptor then shows the pipe.
  const regular = path.join(dir, 'regular.json');
  fs.writeFileSync(regular, '{}');
  const realStat = fs.statSync;
  fs.statSync = (p, ...rest) => (p === fifo ? realStat(regular, ...rest) : realStat(p, ...rest));
  t.after(() => { fs.statSync = realStat; });
  assert.throws(() => readRegularText(fifo), (e) => e.code === 'ENOTREG' && e.message.includes(fifo));
});
