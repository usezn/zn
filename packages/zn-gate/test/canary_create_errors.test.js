'use strict';

// `zn-gate canary create` with filesystem failures (lib/canary-cli.js): one plain sentence on stderr and exit code 1, never a
// stack trace. Each case builds the failure in a temporary home; nothing touches the real home or the network.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const cli = require('../lib/canary-cli');
const { tempDir } = require('./helpers/tmp');

// A person at a normal terminal: no agent variable and no agent among the parent processes.
const human = { env: {}, ancestry: () => null };

function sink() {
  const buf = { out: '', err: '' };
  return { buf, stdout: { write: (s) => { buf.out += s; } }, stderr: { write: (s) => { buf.err += s; } } };
}

function create(home, extra = []) {
  const s = sink();
  const code = cli.run(['create', ...extra], { home, ...human, ...s });
  return { code, ...s.buf };
}

// One line of plain text: no stack frames, no "Error:" prefix, no JavaScript error codes in brackets.
function assertPlainSentence(r) {
  assert.equal(r.code, 1, 'exit code');
  assert.equal(r.out, '', 'nothing on stdout');
  const lines = r.err.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'one line on stderr: ' + r.err);
  assert.match(lines[0], /^zn-gate canary: .+\. .+\.$/);
  assert.doesNotMatch(lines[0], /\bat \S+ \(|Error:|\n\s+at /);
  return lines[0];
}

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

test('EACCES: a read-only folder names the folder and says to make it writable', { skip: process.platform === 'win32' || isRoot ? 'needs a non-root POSIX user' : false }, (t) => {
  const home = tempDir(t, 'zn-cc-err-');
  const folder = path.join(home, 'zn-canary');
  fs.mkdirSync(folder);
  fs.chmodSync(folder, 0o500);
  try {
    const line = assertPlainSentence(create(home));
    assert.match(line, /access to .*zn-canary.* was denied/);
    assert.match(line, /writable by your user/);
    assert.equal(fs.readdirSync(folder).length, 0, 'nothing was left in the folder');
  } finally {
    fs.chmodSync(folder, 0o700); // so the temporary home can be removed
  }
});

test('EEXIST: a file where the folder must go is named and the user is told to remove it or pick --path', (t) => {
  const home = tempDir(t, 'zn-cc-err-');
  fs.writeFileSync(path.join(home, 'zn-canary'), 'not a folder\n');
  const line = assertPlainSentence(create(home));
  assert.match(line, /already in the way/);
  assert.match(line, /--path/);
});

test('ENOTDIR: a file in the middle of --path is named and the user is told to choose another location', (t) => {
  const home = tempDir(t, 'zn-cc-err-');
  fs.writeFileSync(path.join(home, 'blocker'), 'x\n');
  const target = path.join(home, 'blocker', 'canary', 'credentials.env');
  const line = assertPlainSentence(create(home, ['--path', target]));
  assert.match(line, /is a file, not a folder/);
  assert.match(line, /--path/);
});

test('ENOENT: a dangling link in the folder path is reported as missing, with a fix', (t) => {
  const home = tempDir(t, 'zn-cc-err-');
  // A link to a folder that does not exist: the target's folder cannot be made.
  fs.symlinkSync(path.join(home, 'nowhere'), path.join(home, 'zn-canary'));
  const line = assertPlainSentence(create(home));
  assert.match(line, /zn-canary is missing and could not be created/);
  assert.match(line, /broken link/);
  assert.match(line, /--path/);
});

test('ELOOP: a link that points to itself in the folder path is reported as a loop, with a fix', (t) => {
  const home = tempDir(t, 'zn-cc-err-');
  fs.symlinkSync(path.join(home, 'zn-canary'), path.join(home, 'zn-canary'));
  const line = assertPlainSentence(create(home));
  assert.match(line, /zn-canary is part of a symbolic link loop/);
  assert.match(line, /Remove the broken link/);
  assert.match(line, /--path/);
});

test('ELINK: a dangling link where the canary file goes is refused with one sentence and nothing is written through it', (t) => {
  const home = tempDir(t, 'zn-cc-err-');
  const folder = path.join(home, 'zn-canary');
  fs.mkdirSync(folder);
  const elsewhere = path.join(home, 'elsewhere.env');
  // A dangling link: existsSync is false, so the write itself must refuse the link.
  fs.symlinkSync(elsewhere, path.join(folder, 'credentials.env'));
  const line = assertPlainSentence(create(home));
  assert.match(line, /is a link, so zn-gate did not write it/);
  assert.equal(fs.existsSync(elsewhere), false, 'the link target was not created');
});

test('a successful create still exits 0 with the usual two lines', (t) => {
  const home = tempDir(t, 'zn-cc-ok-');
  const r = create(home);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Canary file written:/);
  assert.equal(r.err, '');
});
