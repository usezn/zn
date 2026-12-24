'use strict';

process.env.ZN_STATS = 'off';

// lib/package-registry.js: versionOf and the exported limits (TTL_MS, LATEST_TTL_MS, TIMEOUT_MS, MAX_BYTES).
// A fake fetcher and a fixed clock are used: no network. Package names and dates are made up.

const test = require('node:test');
const assert = require('node:assert/strict');

const reg = require('../lib/package-registry');
const { tempDir } = require('./helpers/tmp');

const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);
const HOUR = 60 * 60 * 1000;
const NPM_URL = (n) => 'https://registry.npmjs.org/' + n.replaceAll('/', '%2F');

function fakeFetch(answer) {
  const calls = [];
  const fetch = (url, options) => { calls.push({ url, options }); return Promise.resolve(typeof answer === 'function' ? answer(url) : answer); };
  fetch.calls = calls;
  return fetch;
}

const npmBody = () => JSON.stringify({
  'dist-tags': { latest: '2.0.0' },
  time: { created: '2025-01-01T00:00:00.000Z', '1.0.0': '2025-01-01T00:00:00.000Z', '2.0.0': '2026-11-05T10:00:00.000Z' },
});

/* ------------------------------- constants ------------------------------- */

test('the exported limits have their documented values', () => {
  assert.equal(reg.TTL_MS, 24 * 60 * 60 * 1000, 'answers are kept one day');
  assert.equal(reg.LATEST_TTL_MS, 60 * 60 * 1000, 'an answer about the latest version is kept one hour');
  assert.equal(reg.TIMEOUT_MS, 2000, 'a lookup is given up after 2 seconds');
  assert.equal(reg.MAX_BYTES, 4 * 1024 * 1024, 'a reply over 4 MiB is dropped');
  assert.ok(reg.LATEST_TTL_MS < reg.TTL_MS);
});

/* ------------------------------- versionOf ------------------------------- */

test('versionOf npm: latest resolves through dist-tags with its publish time', () => {
  const doc = JSON.parse(npmBody());
  assert.deepEqual(reg.versionOf('npm', doc, 'latest'), { version: '2.0.0', created: Date.parse('2026-11-05T10:00:00.000Z') });
});

test('versionOf npm: an exact version is kept as asked, created null when the time is unknown', () => {
  const doc = JSON.parse(npmBody());
  assert.deepEqual(reg.versionOf('npm', doc, '1.0.0'), { version: '1.0.0', created: Date.parse('2025-01-01T00:00:00.000Z') });
  assert.deepEqual(reg.versionOf('npm', doc, '9.9.9'), { version: '9.9.9', created: null });
  assert.deepEqual(reg.versionOf('npm', { time: { '1.0.0': 'not a date' } }, '1.0.0'), { version: '1.0.0', created: null });
  assert.deepEqual(reg.versionOf('npm', {}, '1.0.0'), { version: '1.0.0', created: null });
});

test('versionOf npm: no latest tag, or a wanted value that is not a string, gives null', () => {
  assert.equal(reg.versionOf('npm', {}, 'latest'), null);
  assert.equal(reg.versionOf('npm', { 'dist-tags': 'x' }, 'latest'), null);
  assert.equal(reg.versionOf('npm', { 'dist-tags': { latest: 3 } }, 'latest'), null);
  assert.equal(reg.versionOf('npm', { 'dist-tags': { latest: '' } }, 'latest'), null);
  assert.equal(reg.versionOf('npm', {}, ''), null);
  assert.equal(reg.versionOf('npm', {}, null), null);
});

test('versionOf pypi: latest comes from info.version, created is the earliest upload of that release', () => {
  const doc = {
    info: { version: '1.2.0' },
    releases: {
      '1.2.0': [
        { upload_time_iso_8601: '2026-11-04T08:00:00.000000Z' },
        { upload_time: '2026-11-03T08:00:00' },
        null,
        { upload_time_iso_8601: 'not a date' },
      ],
    },
  };
  assert.deepEqual(reg.versionOf('pypi', doc, 'latest'), { version: '1.2.0', created: Date.parse('2026-11-03T08:00:00Z') });
});

test('versionOf pypi: an exact version with no files, or no releases, has created null', () => {
  const doc = { info: { version: '1.2.0' }, releases: { '1.0.0': [] } };
  assert.deepEqual(reg.versionOf('pypi', doc, '1.0.0'), { version: '1.0.0', created: null });
  assert.deepEqual(reg.versionOf('pypi', doc, '3.0.0'), { version: '3.0.0', created: null });
  assert.deepEqual(reg.versionOf('pypi', { releases: 'x' }, '1.0.0'), { version: '1.0.0', created: null });
});

test('versionOf pypi: no info.version for latest gives null', () => {
  assert.equal(reg.versionOf('pypi', {}, 'latest'), null);
  assert.equal(reg.versionOf('pypi', { info: 'x' }, 'latest'), null);
  assert.equal(reg.versionOf('pypi', { info: { version: 1 } }, 'latest'), null);
});

/* --------------------- the limits as used by lookupMany --------------------- */

test('lookupMany passes TIMEOUT_MS and MAX_BYTES to the fetcher by default', async () => {
  const f = fakeFetch({ status: 200, body: npmBody() });
  await reg.lookupMany([{ eco: 'npm', name: 'example-default-limits' }], { fetch: f, now: () => NOW });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].options, { timeoutMs: reg.TIMEOUT_MS, maxBytes: reg.MAX_BYTES });
});

test('lookupMany drops a reply longer than MAX_BYTES by default', async () => {
  const big = '{"x":"' + 'a'.repeat(reg.MAX_BYTES) + '"}';
  const f = fakeFetch({ status: 200, body: big });
  const r = await reg.lookupMany([{ eco: 'npm', name: 'example-too-big' }], { fetch: f, now: () => NOW });
  assert.deepEqual(r.get('npm:example-too-big'), { error: 'reply too large' });
});

test('lookupMany returns the version answer from versionOf', async () => {
  const f = fakeFetch({ status: 200, body: npmBody() });
  const r = await reg.lookupMany([{ eco: 'npm', name: 'example-ver', version: 'latest' }], { fetch: f, now: () => NOW });
  const a = r.get('npm:example-ver');
  assert.equal(a.state, 'found');
  assert.equal(a.version, '2.0.0');
  assert.equal(a.versionAgeHours, 2);
});

test('a cached latest answer is kept for LATEST_TTL_MS only', async (t) => {
  const stateDir = tempDir(t, 'zn-pkg-latest-ttl-');
  const f = fakeFetch((url) => (url === NPM_URL('example-latest') ? { status: 200, body: npmBody() } : { status: 404, body: '' }));
  const items = [{ eco: 'npm', name: 'example-latest', version: 'latest' }];
  await reg.lookupMany(items, { fetch: f, now: () => NOW, stateDir });
  assert.equal(f.calls.length, 1);
  await reg.lookupMany(items, { fetch: f, now: () => NOW + reg.LATEST_TTL_MS - 1, stateDir });
  assert.equal(f.calls.length, 1, 'still fresh just before the hour');
  await reg.lookupMany(items, { fetch: f, now: () => NOW + reg.LATEST_TTL_MS, stateDir });
  assert.equal(f.calls.length, 2, 'asked again once the hour has passed');
});

test('a cached exact version answer is kept for TTL_MS, longer than LATEST_TTL_MS', async (t) => {
  const stateDir = tempDir(t, 'zn-pkg-exact-ttl-');
  const f = fakeFetch({ status: 200, body: npmBody() });
  const items = [{ eco: 'npm', name: 'example-exact', version: '1.0.0' }];
  await reg.lookupMany(items, { fetch: f, now: () => NOW, stateDir });
  await reg.lookupMany(items, { fetch: f, now: () => NOW + reg.LATEST_TTL_MS + HOUR, stateDir });
  await reg.lookupMany(items, { fetch: f, now: () => NOW + reg.TTL_MS - 1, stateDir });
  assert.equal(f.calls.length, 1, 'fresh for the whole day');
  await reg.lookupMany(items, { fetch: f, now: () => NOW + reg.TTL_MS, stateDir });
  assert.equal(f.calls.length, 2, 'asked again after a day');
});
