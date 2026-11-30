'use strict';
// A value option without a value (scan --format, evidence --output, analyze --key) is a usage error, not a silent default.
// scan audits one folder: a second folder is refused, not skipped. Fictional folders in a temporary directory.
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');

function run(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input: '',
    cwd,
    timeout: 60000,
    env: Object.assign({}, process.env, { NO_COLOR: '1', ZN_STATS: 'off', ZN_LOCAL_ONLY: 'true' }),
  });
}

function folders(t) {
  const dir = tempDir(t, 'zn-cli-opts-');
  fs.mkdirSync(path.join(dir, 'one'));
  fs.mkdirSync(path.join(dir, 'two'));
  return dir;
}

for (const args of [
  ['scan', 'one', '--format'],
  ['scan', 'one', '--include'],
  ['scan', '--exclude'],
  ['scan', '--key'],
  ['analyze', '--key'],
  ['analyze', '--url'],
  ['evidence', '--output'],
  ['evidence', '--format'],
  ['export', '--format'],
]) {
  test(`${args.join(' ')} without a value exits 2 with a message`, (t) => {
    const r = run(args, folders(t));
    assert.strictEqual(r.status, 2, r.stderr);
    assert.match(r.stderr, new RegExp(`${args[args.length - 1]} needs a value`));
    assert.doesNotMatch(r.stderr, /provide text/);
    assert.strictEqual(r.stdout, '');
  });
}

test('an option followed by another option is also a missing value', (t) => {
  const r = run(['scan', 'one', '--exclude', '--local-only'], folders(t));
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /--exclude needs a value/);
});

test('scan with two folders exits 2 and names both, scanning neither', (t) => {
  const r = run(['scan', 'one', 'two'], folders(t));
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /audits one folder, but 2 were given \(one two\)/);
  assert.doesNotMatch(r.stdout, /Target/);
});

test('scan after a bare "--" counts the folders after it too', (t) => {
  const r = run(['scan', '--', 'one', 'two'], folders(t));
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /but 2 were given/);
});

test('scan with one folder and options that take a value still scans it', (t) => {
  const r = run(['scan', '--include', '.md', '--local-only', 'one'], folders(t));
  assert.notStrictEqual(r.status, 2, r.stderr);
  assert.doesNotMatch(r.stderr, /needs a value|audits one folder/);
});

test('analyze still takes its text as positional, with a value option before it', (t) => {
  const r = run(['analyze', '--local-only', 'hello there'], folders(t));
  assert.notStrictEqual(r.status, 2, r.stderr);
  assert.doesNotMatch(r.stderr, /needs a value/);
});
