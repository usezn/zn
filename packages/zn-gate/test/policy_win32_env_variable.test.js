'use strict';

// A PowerShell variable ($env:USERPROFILE) keeps its colon: it is not an NTFS stream separator. Static checks only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dropStreamsAndDots } = require('../lib/win-path');

test('a PowerShell variable keeps its colon', () => {
  for (const w of ['$env:USERPROFILE', '$env:USERPROFILE\\Documents', '$env:HOME']) {
    assert.equal(dropStreamsAndDots(w), w);
  }
});

test('a stream suffix is still dropped', () => {
  assert.equal(dropStreamsAndDots('C:\\Users\\x\\dir::$INDEX_ALLOCATION'), 'C:\\Users\\x\\dir');
});

test('the console and null devices are not refused as unresolved device paths', () => {
  const { normalizeWin32Spelling } = require('../lib/win-path');
  for (const w of [String.raw`\\.\nul`, String.raw`\\.\NUL`, String.raw`\\?\CON`, '//./nul']) {
    assert.equal(normalizeWin32Spelling(w).unresolved, false, w);
  }
  for (const w of [String.raw`\\.\PhysicalDrive0`, String.raw`\\.\nul\..\PhysicalDrive0`, String.raw`\\.\pipe\x`, String.raw`\\?\Volume{0d1e}\x`]) {
    assert.equal(normalizeWin32Spelling(w).unresolved, true, w);
  }
});
