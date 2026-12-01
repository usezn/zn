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
