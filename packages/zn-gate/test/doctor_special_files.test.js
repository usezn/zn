'use strict';
// zn-gate doctor reads ~/.zn/config.json and zn.config.json only when they are regular files: a named pipe there
// would block a plain read for ever. Each check runs in a child process that must end within a few seconds.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LIB = path.join(__dirname, '..', 'lib');
const posix = { skip: process.platform === 'win32' ? 'named pipes in the file system are POSIX only' : false };

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function mkfifo(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return spawnSync('mkfifo', [file]).status === 0;
}

function child(code) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 10000, env: { ...process.env, ZN_STATS: 'off' } });
  return { ...r, ms: Date.now() - started };
}

test('doctor names a pipe at ~/.zn/config.json and does not wait on it', posix, (t) => {
  const home = tempDir(t, 'zn-doctor-fifo-');
  if (!mkfifo(path.join(home, '.zn', 'config.json'))) return t.skip('mkfifo not available');
  const r = child(
    'const stats = require(' + JSON.stringify(path.join(LIB, 'stats')) + ');' +
    'stats._useRealHome(() => ' + JSON.stringify(home) + ');' +
    'const keys = require(' + JSON.stringify(path.join(LIB, 'config-keys')) + ');' +
    'process.stdout.write(JSON.stringify(keys.inspectUserConfig()));'
  );
  assert.equal(r.signal, null, 'the check hung on the pipe');
  assert.equal(r.status, 0, r.stderr);
  const notes = JSON.parse(r.stdout);
  assert.ok(notes.some((n) => /config\.json cannot be used \(it is not a regular file\)/.test(n)), notes.join('\n'));
});

test('doctor skips a pipe at zn.config.json and does not wait on it', posix, (t) => {
  const dir = tempDir(t, 'zn-doctor-rules-fifo-');
  if (!mkfifo(path.join(dir, 'zn.config.json'))) return t.skip('mkfifo not available');
  const r = child(
    'const keys = require(' + JSON.stringify(path.join(LIB, 'config-keys')) + ');' +
    'process.stdout.write(JSON.stringify(keys.inspectRulesFile(' + JSON.stringify(dir) + ')));'
  );
  assert.equal(r.signal, null, 'the check hung on the pipe');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { file: 'zn.config.json', notes: [] });
});

test('a regular zn.config.json is still read', (t) => {
  const dir = tempDir(t, 'zn-doctor-rules-');
  fs.writeFileSync(path.join(dir, 'zn.config.json'), JSON.stringify({ forbiddenPath: ['x'] }));
  const keys = require('../lib/config-keys');
  const res = keys.inspectRulesFile(dir);
  assert.equal(res.notes.length, 1);
  assert.match(res.notes[0], /"forbiddenPath" is not a setting zn reads/);
});
