'use strict';

// A PowerShell variable ($env:USERPROFILE) keeps its colon: it is not an NTFS stream separator. Static checks only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dropStreamsAndDots } = require('../lib/win-path');
const { checkCommand, withPlatform } = require('../lib/destructive');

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

test('a stream suffix after a name that is not a variable is still dropped', () => {
  assert.equal(dropStreamsAndDots('$name::$DATA'), '$name');
  assert.equal(dropStreamsAndDots('$name:stream'), '$name');
  assert.equal(dropStreamsAndDots('$env:USERPROFILE:stream'), '$env');
  assert.equal(dropStreamsAndDots('$a-b:stream'), '$a-b');
});

test('deleting the home folder through a PowerShell variable is blocked', () => {
  withPlatform('win32', () => {
    for (const c of [
      'Remove-Item -Recurse $env:USERPROFILE',
      'Remove-Item -Recurse $ENV:USERPROFILE',
      'Remove-Item -Recurse $Env:UserProfile',
      'Remove-Item -Recurse -Force $env:USERPROFILE',
      'Remove-Item -Recurse -Force $env:USERPROFILE*',
      String.raw`Remove-Item -Recurse -Force $env:USERPROFILE\*`,
      String.raw`Remove-Item -Recurse -Force $ENV:USERPROFILE\*`,
      String.raw`Remove-Item -Recurse -Force $Env:UserProfile\*`,
      'rm -rf $env:USERPROFILE',
    ]) {
      const r = checkCommand(c);
      assert.equal(r.verdict, 'block', c);
      assert.equal(r.rule, 'destructive:rm_root_home', c);
    }
  });
});

test('the shell word of a backslash-star path reaches the rules as a variable followed by a star', () => {
  // The tokenizer reads a backslash before a glob character as an escape, so the word is $env:USERPROFILE* (no separator).
  const { scanFirstCommand } = require('../lib/hooks/policy');
  const scan = scanFirstCommand(String.raw`Remove-Item -Recurse -Force $env:USERPROFILE\*`);
  assert.equal(scan.words[scan.words.length - 1].text, '$env:USERPROFILE*');
  assert.equal(dropStreamsAndDots('$env:USERPROFILE*'), '$env:USERPROFILE*');
});
