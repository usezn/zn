'use strict';

// Fails when a rule layer changes without a version bump, or when its rule ids
// change without an updated snapshot. Regenerate the snapshot with
// node scripts/update-rules-snapshot.js (see CONTRIBUTING.md).

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { LAYERS, SNAPSHOT_DIR, computeLayer, compareLayer, compareVersions, readSnapshot } = require('./helpers/rules_snapshot');

const snapshot = readSnapshot();

test('the rules snapshot is committed', () => {
  assert.ok(snapshot, `missing ${SNAPSHOT_DIR}: run node packages/zn-gate/scripts/update-rules-snapshot.js from the repository root`);
});

for (const name of Object.keys(LAYERS)) {
  test(`${name} layer matches the committed snapshot`, () => {
    const actual = computeLayer(name);
    const expected = snapshot && snapshot.layers[name];
    const problems = compareLayer(name, expected, actual).map((p) => p.message);
    assert.equal(problems.length, 0, problems.join('\n'));
  });
}

test('every snapshot file on disk is a valid entry for its layer and version', () => {
  for (const name of Object.keys(LAYERS)) {
    const dir = path.join(SNAPSHOT_DIR, name);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = /^(\d{4}-\d{2}-\d{2}\.\d+)\.json$/.exec(f);
      assert.ok(m, `${name}/${f} is not named <YYYY-MM-DD>.<N>.json`);
      const entry = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      assert.equal(entry.version, m[1], `${name}/${f} declares version ${entry.version}`);
      assert.match(entry.version, /^\d{4}-\d{2}-\d{2}\.\d+$/, `${name}/${f} has an invalid version`);
      assert.ok(Array.isArray(entry.ids) && entry.sha256 && typeof entry.sha256 === 'object', `${name}/${f} is missing ids or sha256`);
    }
  }
});

test('versions compare the integer suffix numerically, not as text', () => {
  assert.ok(compareVersions('2026-10-22.10', '2026-10-22.9') > 0);
  assert.ok(compareVersions('2026-10-22.9', '2026-10-22.10') < 0);
  assert.ok(compareVersions('2026-10-22.6', '2026-10-22.57') < 0);
  assert.equal(compareVersions('2026-10-22.9', '2026-10-22.9'), 0);
  assert.ok(compareVersions('2026-10-23.1', '2026-10-22.99') > 0);
  assert.ok(compareVersions('2026-10-21.99', '2026-10-22.1') < 0);
});

// compareLayer keeps the same verdicts as the single-file snapshot had.
const entry = (version, hash, ids = ['a']) => ({ version, ids, sha256: { 'lib/rules.js': hash } });
const codes = (entries, actual) => compareLayer('rules', entries, actual).map((p) => p.code);

test('a changed file with the same version is unbumped', () => {
  assert.deepEqual(codes([entry('2026-11-11.2', 'h1')], entry('2026-11-11.2', 'h2')), ['unbumped']);
});

test('a changed file with a lower version is backwards', () => {
  assert.deepEqual(codes([entry('2026-11-11.2', 'h1')], entry('2026-11-11.1', 'h2')), ['backwards']);
});

test('a newer version without an entry is stale until the snapshot is regenerated', () => {
  assert.deepEqual(codes([entry('2026-11-11.2', 'h1')], entry('2026-11-11.3', 'h1')), ['stale']);
  assert.deepEqual(codes([entry('2026-11-11.2', 'h1')], entry('2026-11-11.3', 'h2')), ['stale']);
});

test('going back to an older recorded version is rejected', () => {
  const entries = [entry('2026-11-11.2', 'h1'), entry('2026-11-11.3', 'h2')];
  assert.deepEqual(codes(entries, entry('2026-11-11.2', 'h1')), ['backwards']);
});

test('added or removed ids are reported', () => {
  assert.deepEqual(codes([entry('2026-11-11.2', 'h1', ['a'])], entry('2026-11-11.2', 'h1', ['a', 'b'])), ['ids']);
});

test('a layer with no entries is invalid', () => {
  assert.deepEqual(codes([], entry('2026-11-11.2', 'h1')), ['invalid']);
});

const fsx = require('node:fs');
const osx = require('node:os');
const pathx = require('node:path');
const { spawnSync } = require('node:child_process');
const GENERATOR = pathx.join(__dirname, '..', 'scripts', 'update-rules-snapshot.js');

// Copies the committed fixtures except `skip`, runs the generator on the copy with `args`, returns { r, dir }.
function runGenerator(skip, args) {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'zn-snap-'));
  for (const name of Object.keys(LAYERS)) {
    if (skip.includes(name)) continue;
    fsx.cpSync(pathx.join(SNAPSHOT_DIR, name), pathx.join(dir, name), { recursive: true });
  }
  const r = spawnSync(process.execPath, [GENERATOR, '--dir', dir, ...args], { encoding: 'utf8' });
  return { r, dir };
}

test('the generator writes the first entry of a layer named with --new-layer', () => {
  // A history folder with nothing in git: the layer counts as never committed.
  const { r, dir } = runGenerator(['command'], ['--new-layer', 'command', '--history-dir', 'test/fixtures/never_committed']);
  try {
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fsx.readdirSync(pathx.join(dir, 'command')).some((f) => f.endsWith('.json')));
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('the generator refuses an existing layer whose fixtures are gone', () => {
  for (const args of [[], ['--new-layer', 'command']]) {
    const { r, dir } = runGenerator(['policy'], args);
    try {
      assert.notEqual(r.status, 0, 'the generator accepted a missing policy folder');
      assert.equal(fsx.existsSync(pathx.join(dir, 'policy')), false, 'it wrote a policy entry anyway');
    } finally {
      fsx.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('the generator is told about a new layer explicitly: without the flag a missing layer fails', () => {
  const { r, dir } = runGenerator(['command'], []);
  try {
    assert.notEqual(r.status, 0);
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('--new-layer is refused for a layer whose fixtures are in git, even with the folder deleted', () => {
  const { r, dir } = runGenerator(['policy'], ['--new-layer', 'policy']);
  try {
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /already in git/);
    assert.equal(fsx.existsSync(pathx.join(dir, 'policy')), false);
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});
