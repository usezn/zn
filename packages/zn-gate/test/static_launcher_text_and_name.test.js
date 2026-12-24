'use strict';
process.env.ZN_STATS = 'off';

// execText (the readable command line of an exec-form hook) and isStaticLauncher (whether a program path names the static
// launcher) from lib/agents/static-launcher.js. Each case works in a temporary folder; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const sl = require('../lib/agents/static-launcher');
const { shQuote } = require('../lib/shell-quote');
const { tempDir } = require('./helpers/tmp');

test('execText quotes a launcher path and a hook path that contain spaces, and leaves plain words bare', (t) => {
  const dir = path.join(tempDir(t, 'zn-sl-text-'), 'hooks folder');
  fs.mkdirSync(dir);
  const file = path.join(dir, sl.NAME);
  const hook = path.join(dir, 'my hook.js');
  const text = sl.execText(sl.execParts(file, 'zcode', 'PreToolUse', hook, ['--mode', 'check']));
  // shQuote writes a backslash as a quoted escape, so on Windows the paths read differently from the POSIX ones.
  assert.equal(text, shQuote(file) + ' zcode PreToolUse ' + shQuote(hook) + ' --mode check');
});

test('execText quotes the program even when it has no space', () => {
  assert.equal(sl.execText(['/opt/example/' + sl.NAME, 'claude-code']), "'/opt/example/" + sl.NAME + "' claude-code");
});

test('isStaticLauncher is true for the launcher file the install writes, also in a folder with spaces', (t) => {
  const dir = path.join(tempDir(t, 'zn-sl-name-'), 'hooks folder');
  fs.mkdirSync(dir);
  const file = path.join(dir, sl.NAME);
  fs.writeFileSync(file, 'fake launcher bytes\n');
  assert.equal(sl.isStaticLauncher(file), true);
  assert.equal(sl.isStaticLauncher('C:\\Example Dir\\hooks\\' + sl.NAME), true);
});

test('isStaticLauncher is false for an ordinary file the install did not write', (t) => {
  const dir = tempDir(t, 'zn-sl-other-');
  const other = path.join(dir, 'other hook.sh');
  fs.writeFileSync(other, '#!/bin/sh\nexit 0\n');
  assert.equal(sl.isStaticLauncher(other), false);
  // The launcher's name with something added, or as a relative path, does not count either.
  assert.equal(sl.isStaticLauncher(path.join(dir, sl.NAME + '.bak')), false);
  assert.equal(sl.isStaticLauncher(sl.NAME), false);
  assert.equal(sl.isStaticLauncher(undefined), false);
});
