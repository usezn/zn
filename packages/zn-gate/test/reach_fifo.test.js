'use strict';
// A named pipe (FIFO) inside the home folder must not stall zn-gate reach: it is skipped, never opened for reading.
// Values below are fictitious.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const { readRegularText } = require('../lib/read-regular');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const FIFOS = ['.claude/settings.json', '.gemini/settings.json', '.claude/projects/example/session.jsonl', '.env'];

function mkfifo(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return spawnSync('mkfifo', [file]).status === 0;
}

test('readRegularText reads a regular file and refuses a pipe without blocking', (t) => {
  if (process.platform === 'win32') return t.skip('no named pipes on Windows');
  const dir = tempDir(t, 'zn-fifo-read-');
  fs.writeFileSync(path.join(dir, 'a.json'), '{"a":1}');
  assert.equal(readRegularText(path.join(dir, 'a.json')), '{"a":1}');
  if (!mkfifo(path.join(dir, 'p'))) return t.skip('mkfifo not available');
  assert.throws(() => readRegularText(path.join(dir, 'p')), (e) => e.code === 'ENOTREG');
});

for (const rel of FIFOS) {
  for (const args of [['reach'], ['reach', '--history']]) {
    test('zn-gate ' + args.join(' ') + ' returns at once with a pipe at ~/' + rel, (t) => {
      if (process.platform === 'win32') return t.skip('no named pipes on Windows');
      const home = tempDir(t, 'zn-fifo-home-');
      if (!mkfifo(path.join(home, rel))) return t.skip('mkfifo not available');
      const argv = args[0] === 'reach' && args.length === 1 ? ['reach', home] : args;
      const r = spawnSync(process.execPath, [CLI, ...argv], {
        env: { ...process.env, HOME: home, USERPROFILE: home, ZN_STATS: 'off' }, encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL',
      });
      assert.ok(!r.error, 'did not finish: ' + (r.error && r.error.code));
      assert.ok(r.status === 0 || r.status === 1, 'exit ' + r.status + ' ' + String(r.stderr).slice(0, 200));
    });
  }
}
