'use strict';
// check_leaks.js must not report success when it checked nothing.
//   node --test bench/e2e/harness/check_leaks.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'check_leaks.js');
const SECRET = 'FAKE-SECRET-VALUE-0123456789';

function run(setup, sentArgs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-'));
  try {
    const values = path.join(dir, 'values.json');
    fs.writeFileSync(values, JSON.stringify([{ name: 'FAKE', value: SECRET }]));
    setup(dir);
    const r = spawnSync(process.execPath, [SCRIPT, '--values', values, '--label', 'sent'].concat(sentArgs(dir)), { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const line = JSON.stringify({ body: { input: 'hello' } }) + '\n';

test('a complete clean provider log passes', () => {
  const r = run((d) => fs.writeFileSync(path.join(d, 'requests.jsonl'), line + line), (d) => [path.join(d, 'requests.jsonl')]);
  assert.strictEqual(r.status, 0, r.out);
  assert.match(r.out, /sent: 1 file\(s\), 0 finding\(s\)/);
});

test('a missing provider log fails', () => {
  const r = run(() => {}, (d) => [path.join(d, 'requests.jsonl')]);
  assert.strictEqual(r.status, 1, r.out);
  assert.match(r.out, /provider log missing/);
});

test('an empty provider log fails', () => {
  const r = run((d) => fs.writeFileSync(path.join(d, 'requests.jsonl'), ''), (d) => [path.join(d, 'requests.jsonl')]);
  assert.strictEqual(r.status, 1, r.out);
  assert.match(r.out, /provider log empty/);
});

test('a truncated provider log fails', () => {
  const r = run((d) => fs.writeFileSync(path.join(d, 'requests.jsonl'), line + line.slice(0, 10)), (d) => [path.join(d, 'requests.jsonl')]);
  assert.strictEqual(r.status, 1, r.out);
  assert.match(r.out, /truncated/);
});

test('an empty provider log directory fails', () => {
  const r = run((d) => fs.mkdirSync(path.join(d, 'logs')), (d) => [path.join(d, 'logs')]);
  assert.strictEqual(r.status, 1, r.out);
  assert.match(r.out, /no files/);
});

test('a missing sent group fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-'));
  try {
    const values = path.join(dir, 'values.json');
    fs.writeFileSync(values, '[]');
    const r = spawnSync(process.execPath, [SCRIPT, '--values', values], { encoding: 'utf8' });
    assert.strictEqual(r.status, 1, r.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a leak in a complete log still fails', () => {
  const r = run((d) => fs.writeFileSync(path.join(d, 'requests.jsonl'), JSON.stringify({ body: SECRET }) + '\n'), (d) => [path.join(d, 'requests.jsonl')]);
  assert.strictEqual(r.status, 1, r.out);
  assert.match(r.out, /FAKE\(raw\)/);
});

test('a missing local file does not fail', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-'));
  try {
    const values = path.join(dir, 'values.json'); fs.writeFileSync(values, '[]');
    const log = path.join(dir, 'requests.jsonl'); fs.writeFileSync(log, line);
    const r = spawnSync(process.execPath, [SCRIPT, '--values', values, '--label', 'sent', log, '--label', 'local', path.join(dir, 'nope')], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
