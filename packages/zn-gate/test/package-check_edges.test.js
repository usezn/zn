'use strict';

process.env.ZN_STATS = 'off';
delete process.env.ZN_PACKAGE_CHECK;

// Edge cases of three small helpers of the package install check: pypiNormalise (PyPI name
// normalisation), indexOf (the index of a list of names) and noticeOf (the note shown to the user).
// Pure functions: no files, no network. Fictitious package names only.

const test = require('node:test');
const assert = require('node:assert/strict');

const pc = require('../lib/package-check');

// ---- pypiNormalise ----

test('pypiNormalise: empty string stays empty', () => {
  assert.equal(pc.pypiNormalise(''), '');
});

test('pypiNormalise: non-string input is turned into a string first', () => {
  assert.equal(pc.pypiNormalise(null), 'null');
  assert.equal(pc.pypiNormalise(undefined), 'undefined');
  assert.equal(pc.pypiNormalise(42), '42');
});

test('pypiNormalise: runs of mixed separators become one dash', () => {
  assert.equal(pc.pypiNormalise('Fake__Pkg..Name-_.Tool'), 'fake-pkg-name-tool');
  assert.equal(pc.pypiNormalise('-_.'), '-');
});

test('pypiNormalise: leading and trailing separators are kept as one dash', () => {
  assert.equal(pc.pypiNormalise('__fakepkg__'), '-fakepkg-');
});

test('pypiNormalise: other characters are left alone', () => {
  assert.equal(pc.pypiNormalise('Fake Pkg+1'), 'fake pkg+1');
});

test('pypiNormalise: the result is stable when applied twice', () => {
  for (const n of ['Fake.Pkg', 'fake_pkg', 'FAKE--PKG', 'a', '']) {
    const once = pc.pypiNormalise(n);
    assert.equal(pc.pypiNormalise(once), once, n);
  }
});

// ---- indexOf ----

test('indexOf: an empty list gives an empty index', () => {
  for (const eco of ['npm', 'pypi']) {
    const idx = pc.indexOf([], eco);
    assert.equal(idx.eco, eco);
    assert.equal(idx.all.size, 0);
    assert.deepEqual(idx.unscoped, []);
    assert.deepEqual(idx.scoped, []);
    assert.deepEqual(idx.scopes, []);
  }
});

test('indexOf: a value that is not a list throws', () => {
  assert.throws(() => pc.indexOf(null, 'npm'), TypeError);
  assert.throws(() => pc.indexOf(undefined, 'pypi'), TypeError);
});

test('indexOf: npm names are lowercased, deduplicated and sorted', () => {
  const idx = pc.indexOf(['Zeta-Fake', 'alpha-fake', 'ZETA-FAKE', 'beta-fake'], 'npm');
  assert.deepEqual([...idx.all], ['alpha-fake', 'beta-fake', 'zeta-fake']);
  assert.deepEqual(idx.unscoped, ['alpha-fake', 'beta-fake', 'zeta-fake']);
  assert.equal(idx.normalise('Mixed_Case.Name'), 'mixed_case.name');
});

test('indexOf: npm scoped names are split out and their scopes listed once', () => {
  const idx = pc.indexOf(['@fake-b/one', '@fake-a/two', '@Fake-A/three', 'plain-fake'], 'npm');
  assert.deepEqual(idx.scoped, ['@fake-a/three', '@fake-a/two', '@fake-b/one']);
  assert.deepEqual(idx.scopes, ['@fake-a', '@fake-b']);
  assert.deepEqual(idx.unscoped, ['plain-fake']);
});

test('indexOf: pypi names use PyPI normalisation and have no scopes', () => {
  const idx = pc.indexOf(['Fake_Pkg', 'fake.pkg', 'fake-pkg', '@fake/odd'], 'pypi');
  assert.deepEqual([...idx.all], ['@fake/odd', 'fake-pkg']);
  assert.deepEqual(idx.scoped, []);
  assert.deepEqual(idx.scopes, []);
  assert.equal(idx.normalise, pc.pypiNormalise);
});

test('indexOf: an unknown ecosystem lowercases only and does not split scopes', () => {
  const idx = pc.indexOf(['@Fake/One', 'Fake_Two'], 'other');
  assert.equal(idx.eco, 'other');
  assert.deepEqual(idx.unscoped, ['@fake/one', 'fake_two']);
  assert.deepEqual(idx.scoped, []);
});

test('indexOf: non-string entries are turned into strings', () => {
  const idx = pc.indexOf([7, 'seven'], 'npm');
  assert.deepEqual([...idx.all], ['7', 'seven']);
});

// ---- noticeOf ----

const lock = { eco: 'npm', kind: 'no_lockfile', suggest: false };
const fresh = (name, hours, version = '1.0.0') => ({ eco: 'npm', kind: 'fresh_version', name, version, hours });

test('noticeOf: nothing to note gives null', () => {
  assert.equal(pc.noticeOf(undefined), null);
  assert.equal(pc.noticeOf(null), null);
  assert.equal(pc.noticeOf([]), null);
});

test('noticeOf: one notice is a single sentence ending with a full stop', () => {
  const t = pc.noticeOf([lock]);
  assert.ok(t.startsWith('zn notice (the command still runs): '), t);
  assert.ok(t.endsWith('.'), t);
  assert.ok(!t.includes('more'), t);
  assert.ok(!t.includes('--ignore-scripts'), t);
});

test('noticeOf: the lockfile notice mentions --ignore-scripts when suggested', () => {
  assert.match(pc.noticeOf([{ ...lock, suggest: true }]), /--ignore-scripts/);
});

test('noticeOf: exactly four notices are all shown, with no count', () => {
  const t = pc.noticeOf([fresh('fake-a', 2), fresh('fake-b', 3), fresh('fake-c', 4), fresh('fake-d', 5)]);
  for (const n of ['fake-a', 'fake-b', 'fake-c', 'fake-d']) assert.ok(t.includes('`' + n + '`'), n);
  assert.ok(!t.includes('more'), t);
});

test('noticeOf: past four notices the rest are counted, not shown', () => {
  const list = ['fake-a', 'fake-b', 'fake-c', 'fake-d', 'fake-e', 'fake-f'].map((n) => fresh(n, 5));
  const t = pc.noticeOf(list);
  assert.ok(t.includes('`fake-d`'), t);
  assert.ok(!t.includes('`fake-e`') && !t.includes('`fake-f`'), t);
  assert.ok(t.endsWith('; and 2 more.'), t);
});

test('noticeOf: hour boundaries of a fresh version', () => {
  assert.match(pc.noticeOf([fresh('fake-a', 0)]), /published less than an hour ago, less than 72 hours/);
  assert.match(pc.noticeOf([fresh('fake-a', 1)]), /published 1 hour ago/);
  assert.match(pc.noticeOf([fresh('fake-a', 71)]), /published 71 hours ago/);
});

test('noticeOf: the version is cut to registry characters and 64 characters', () => {
  const t = pc.noticeOf([fresh('fake-a', 2, '1.0.0;`x` y')]);
  assert.ok(t.includes('version 1.0.0xy was published'), t);
  const long = pc.noticeOf([fresh('fake-a', 2, '9'.repeat(100))]);
  assert.ok(long.includes('version ' + '9'.repeat(64) + ' was published'), long);
});

test('noticeOf: a pypi notice names a Python package', () => {
  const t = pc.noticeOf([{ ...fresh('fake-py', 3), eco: 'pypi' }]);
  assert.ok(t.includes('Python package `fake-py` version 1.0.0'), t);
});
