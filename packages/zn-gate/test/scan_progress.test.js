'use strict';
// `zn-gate scan` shows progress on stderr only when stderr is a terminal. Everything else stays as it was.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createScanProgress } = require('../lib/scan-progress');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const ENV = { ...process.env, ZN_LOCAL_ONLY: 'true' };

function fakeStream(isTTY) {
  const out = [];
  return { isTTY, out, write(t) { out.push(t); } };
}

test('a terminal gets a throttled progress line and a final count', () => {
  const stream = fakeStream(true);
  let t = 1000;
  const p = createScanProgress(stream, {}, () => t);
  p.searching();
  p.update(0, 10, 0);
  t += 50;
  p.update(1, 10, 0); // inside the 200 ms window: not written
  t += 300;
  p.update(5, 10, 2);
  t += 1150;
  p.finish(10, 2);
  const text = stream.out.join('');
  assert.ok(text.includes('\rLooking for files to scan...'));
  assert.ok(text.includes('\rScanning: 0 of 10 files, 0 finding(s)'));
  assert.ok(!text.includes('Scanning: 1 of 10'));
  assert.ok(text.includes('\rScanning: 5 of 10 files, 2 finding(s)'));
  assert.ok(text.endsWith('Scanned 10 file(s), 2 finding(s) in 1.5 s\n'));
});

test('no output when stderr is not a terminal or the terminal is dumb', () => {
  for (const [isTTY, env] of [[false, {}], [undefined, {}], [true, { TERM: 'dumb' }]]) {
    const stream = fakeStream(isTTY);
    const p = createScanProgress(stream, env);
    p.searching();
    p.update(1, 2, 0);
    p.finish(2, 0);
    assert.deepStrictEqual(stream.out, []);
  }
});

test('scan output on a pipe has no progress text and is the same in every format', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-progress-'));
  try {
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(dir, `f${i}.md`), `hello ${i}\n`);
    for (const fmt of ['text', 'json', 'github']) {
      const r = spawnSync(process.execPath, [CLI, 'scan', dir, '--format', fmt], { encoding: 'utf8', env: ENV });
      assert.strictEqual(r.stderr, '', fmt);
      assert.ok(!r.stdout.includes('\r'), fmt);
      assert.ok(!/Looking for files|Scanning:|Scanned \d+ file\(s\)/.test(r.stdout), fmt);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
