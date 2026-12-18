'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input: '' });
}

test('reach --json given twice says the flag was repeated and exits 2', () => {
  const r = run(['reach', '--json', '--json']);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /zn-gate reach: --json was given more than once/);
  assert.doesNotMatch(r.stderr, /choose one of/);
  assert.strictEqual(r.stdout, '');
});

test('reach --sarif given twice says the flag was repeated and exits 2', () => {
  const r = run(['reach', '--sarif', '--sarif']);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /zn-gate reach: --sarif was given more than once/);
  assert.strictEqual(r.stdout, '');
});

test('reach --json with --sarif keeps the choose-one message and exits 2', () => {
  const r = run(['reach', '--json', '--sarif']);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /zn-gate reach: choose one of --json and --sarif/);
  assert.doesNotMatch(r.stderr, /more than once/);
  assert.strictEqual(r.stdout, '');
});

test('reach --sarif with --json keeps the choose-one message and exits 2', () => {
  const r = run(['reach', '--sarif', '--json']);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /zn-gate reach: choose one of --json and --sarif/);
  assert.strictEqual(r.stdout, '');
});
