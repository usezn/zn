'use strict';
/* Claude Code managed settings folder: unreadable drop-in folder, not a folder, files anyone can change. */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { claudeCodePolicyWarnings } = require('../lib/agents/managed-policy');

const posix = process.platform !== 'win32';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

function mk(t) {
  const dir = path.join(tempDir(t, 'zn-ccfold-'), 'managed');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  return dir;
}
const run = (dir) => claudeCodePolicyWarnings({ managedDir: dir, userSettings: [], mcp: false, platform: 'linux' });

test('no managed folder: no warning', (t) => {
  assert.deepEqual(run(mk(t)), []);
});

test('managed-settings.d that is a regular file warns', (t) => {
  const dir = mk(t);
  fs.writeFileSync(path.join(dir, 'managed-settings.d'), '{}');
  const w = run(dir);
  assert.equal(w.length, 1);
  assert.match(w[0], /is not a folder/);
});

test('unreadable managed-settings.d warns', { skip: !posix || isRoot }, (t) => {
  const dir = mk(t);
  const d = path.join(dir, 'managed-settings.d');
  fs.mkdirSync(d);
  fs.chmodSync(d, 0o000);
  let w;
  try { w = run(dir); } finally { fs.chmodSync(d, 0o755); }
  assert.ok(w.some((x) => /could not read the Claude Code managed settings folder/.test(x)), w.join('\n'));
});

test('files and folders anyone can write warn', { skip: !posix }, (t) => {
  const dir = mk(t);
  const d = path.join(dir, 'managed-settings.d');
  fs.mkdirSync(d);
  const f = path.join(d, '50-x.json');
  fs.writeFileSync(f, '{}');
  fs.chmodSync(f, 0o666);
  const w = run(dir);
  assert.equal(w.length, 1);
  assert.match(w[0], /file .*50-x\.json can be changed by any user/);
  fs.chmodSync(f, 0o644);
  fs.chmodSync(dir, 0o777);
  const w2 = run(dir);
  assert.equal(w2.length, 1);
  assert.match(w2[0], /folder .*managed can be changed by any user/);
  fs.chmodSync(dir, 0o755);
  assert.deepEqual(run(dir), []);
});

test('writable check is skipped on Windows', { skip: !posix }, (t) => {
  const dir = mk(t);
  fs.chmodSync(dir, 0o777);
  assert.deepEqual(claudeCodePolicyWarnings({ managedDir: dir, userSettings: [], mcp: false, platform: 'win32' }), []);
});
