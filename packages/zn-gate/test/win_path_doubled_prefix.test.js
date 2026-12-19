'use strict';

// Static strings only. The extended-length and device prefixes written with every backslash doubled (the text a shell
// unquotes to the single form) map like the single form. Python's win_path.py takes the same forms (tests/test_win_path_spellings.py).

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeWin32Spelling } = require('../lib/win-path');

const norm = (t) => { const n = normalizeWin32Spelling(t); return [n.text, n.unresolved]; };

test('doubled extended-length and device prefixes map to the drive form', () => {
  const cases = [
    ['\\\\\\\\?\\\\C:\\\\Users\\\\x\\\\.zn\\\\config.json', 'C:\\\\Users\\\\x\\\\.zn\\\\config.json'],
    ['\\\\\\\\.\\\\C:\\\\Users\\\\x', 'C:\\\\Users\\\\x'],
    ['\\\\\\\\?\\\\C:', 'C:/'],
    ['\\\\\\\\?\\\\UNC\\\\localhost\\\\c$\\\\Users\\\\x', 'c:\\\\Users\\\\x'],
    ['\\\\\\\\.\\\\UNC\\\\127.0.0.1\\\\C$\\\\Users\\\\x', 'C:\\\\Users\\\\x'],
    ['\\\\\\\\?\\\\c:/x', 'c:/x'],
  ];
  for (const [input, want] of cases) assert.deepEqual(norm(input), [want, false], input);
});

test('mixed separators and three-separator forms map too', () => {
  const cases = [
    ['//?//C://x', 'C://x'],
    ['\\\\\\\\?//C:\\\\x', 'C:\\\\x'],
    ['////.//C:/x', 'C:/x'],
    ['\\\\\\?\\C:\\x', 'C:\\x'],
    ['\\\\\\\\?\\\\UNC//localhost\\\\c$/x', 'c:/x'],
  ];
  for (const [input, want] of cases) assert.deepEqual(norm(input), [want, false], input);
});

test('a doubled device prefix that names no drive is unresolved', () => {
  for (const prefix of ['\\\\\\\\?\\\\', '\\\\\\\\.\\\\', '//?//', '////.//']) {
    assert.equal(normalizeWin32Spelling(prefix + 'Volume{0d1e}\\\\Users\\\\x').unresolved, true, prefix + 'Volume');
  }
  assert.equal(normalizeWin32Spelling('\\\\\\\\.\\\\PhysicalDrive0').unresolved, true);
  assert.equal(normalizeWin32Spelling('\\\\\\\\.\\\\pipe\\\\x').unresolved, true);
});

test('quotes around the word are not part of the path (the caller strips them); a quoted prefix still maps once unquoted', () => {
  assert.deepEqual(norm('\\\\\\\\?\\\\C:\\\\example\\\\notes.txt'), ['C:\\\\example\\\\notes.txt', false]);
  // A word that still carries its quote is not a path start: nothing is mapped, nothing is refused.
  assert.deepEqual(norm('"\\\\\\\\?\\\\C:\\\\x"'), ['"\\\\\\\\?\\\\C:\\\\x"', false]);
});

test('controls: another host share, the null device and look-alikes stay as they are', () => {
  for (const t of ['\\\\\\\\server\\\\share\\\\x', '\\\\server\\share\\x', '\\\\\\\\.\\\\NUL', '\\\\.\\NUL']) {
    assert.deepEqual(norm(t), [t, false], t);
  }
  // five separators are not a prefix; a single-separator dot without a device name is an ordinary path
  for (const t of ['\\\\\\\\\\?\\C:\\x', '\\.\\x', '/./src']) assert.deepEqual(norm(t), [t, false], t);
});
