'use strict';

process.env.ZN_STATS = 'off';

// versionOf: which version a registry document names and when it was published. Small hand-written documents only, no
// network.

const test = require('node:test');
const assert = require('node:assert/strict');
const { versionOf } = require('../lib/package-registry');

const NPM_DOC = {
  'dist-tags': { latest: '2.1.0' },
  time: { '2.0.0': '2024-03-01T10:00:00.000Z', '2.1.0': '2024-05-02T12:30:00.000Z' },
};

test('npm: latest reads dist-tags.latest and its time entry', () => {
  assert.deepEqual(versionOf('npm', NPM_DOC, 'latest'), { version: '2.1.0', created: Date.parse('2024-05-02T12:30:00.000Z') });
});

test('npm: an exact version is returned as is, with its time entry', () => {
  assert.deepEqual(versionOf('npm', NPM_DOC, '2.0.0'), { version: '2.0.0', created: Date.parse('2024-03-01T10:00:00.000Z') });
});

test('npm: an exact version without a time entry still returns the version', () => {
  assert.deepEqual(versionOf('npm', NPM_DOC, '9.9.9'), { version: '9.9.9', created: null });
});

test('npm: latest without a dist-tags object gives null', () => {
  assert.equal(versionOf('npm', { time: {} }, 'latest'), null);
  assert.equal(versionOf('npm', { 'dist-tags': 'nope' }, 'latest'), null);
});

test('npm: latest with no latest tag gives null', () => {
  assert.equal(versionOf('npm', { 'dist-tags': { next: '3.0.0-beta.1' } }, 'latest'), null);
});

test('npm: a missing wanted version gives null', () => {
  assert.equal(versionOf('npm', NPM_DOC, ''), null);
  assert.equal(versionOf('npm', NPM_DOC, undefined), null);
});

test('npm: a time entry that does not parse gives created null', () => {
  const doc = { 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': 'not a date' } };
  assert.deepEqual(versionOf('npm', doc, 'latest'), { version: '1.0.0', created: null });
});

const PYPI_DOC = {
  info: { version: '1.4.0' },
  releases: {
    '1.4.0': [
      { upload_time_iso_8601: '2024-06-10T08:00:00.000000Z' },
      { upload_time_iso_8601: '2024-06-09T08:00:00.000000Z' },
    ],
    '1.3.0': [],
  },
};

test('pypi: latest reads info.version and the earliest upload', () => {
  assert.deepEqual(versionOf('pypi', PYPI_DOC, 'latest'), { version: '1.4.0', created: Date.parse('2024-06-09T08:00:00.000Z') });
});

test('pypi: an exact version with no files listed still returns the version', () => {
  assert.deepEqual(versionOf('pypi', PYPI_DOC, '1.3.0'), { version: '1.3.0', created: null });
  assert.deepEqual(versionOf('pypi', PYPI_DOC, '0.1.0'), { version: '0.1.0', created: null });
});

test('pypi: latest on a document without info gives null', () => {
  assert.equal(versionOf('pypi', { releases: {} }, 'latest'), null);
});
