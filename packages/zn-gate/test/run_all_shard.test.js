'use strict';
// run-all.js --shard=I/N: the N parts together list exactly the steps of a run without --shard, each once.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseShard, shard } = require('./run-all.js');

const testDir = __dirname;
const root = path.resolve(testDir, '..');

function list(extra) {
  const r = spawnSync(process.execPath, [path.join(testDir, 'run-all.js'), '--list', ...extra], { cwd: root, encoding: 'utf8' });
  return { status: r.status, lines: r.stdout.split('\n').filter(Boolean), stderr: r.stderr };
}

test('the parts of --shard=I/3 cover the full list once, and none is empty', () => {
  const all = list([]);
  assert.strictEqual(all.status, 0, all.stderr);
  const seen = [];
  for (let i = 1; i <= 3; i++) {
    const part = list(['--shard=' + i + '/3']);
    assert.strictEqual(part.status, 0, part.stderr);
    assert.ok(part.lines.length > 0, 'part ' + i + ' is empty');
    seen.push(...part.lines);
  }
  assert.strictEqual(new Set(seen).size, seen.length, 'a step is in two parts');
  assert.deepStrictEqual([...seen].sort(), [...all.lines].sort());
});

test('--shard=1/1 lists the same steps as no --shard', () => {
  assert.deepStrictEqual(list(['--shard=1/1']).lines, list([]).lines);
});

test('a bad --shard is refused', () => {
  for (const bad of ['--shard', '--shard=0/3', '--shard=4/3', '--shard=1/0', '--shard=a/b', '--shard=1/3/2']) {
    assert.throws(() => parseShard([bad]), /--shard must be/, bad);
    const r = list([bad]);
    assert.notStrictEqual(r.status, 0, bad);
  }
  assert.strictEqual(parseShard(['--list']), null);
  assert.deepStrictEqual(parseShard(['--shard=2/3']), { i: 2, n: 3 });
});

test('shard() splits node --test files by position and other steps by their own position', () => {
  const steps = [
    { label: 'a', args: ['a'] },
    { label: 'b', args: ['b'] },
    { label: 'node --test', args: ['--test', 'f0', 'f1', 'f2', 'f3'], files: ['f0', 'f1', 'f2', 'f3'] },
    { label: 'c', args: ['c'] },
  ];
  const p1 = shard(steps, { i: 1, n: 2 });
  const p2 = shard(steps, { i: 2, n: 2 });
  assert.deepStrictEqual(p1.map((s) => s.files || s.label), ['a', ['f0', 'f2'], 'c']);
  assert.deepStrictEqual(p2.map((s) => s.files || s.label), ['b', ['f1', 'f3']]);
  assert.deepStrictEqual(p1[1].args, ['--test', 'f0', 'f2']);
});
