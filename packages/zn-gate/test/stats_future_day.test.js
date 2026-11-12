'use strict';
// The future-day check in lib/stats.js, seen through summary() with a fixed fake now:
// yesterday, today and tomorrow count (tomorrow is inside the one-day slack for clock skew),
// the day after tomorrow does not, and a day key that is not a date never counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-stats-future-day-test-'));
process.env.ZN_HOME = home;
process.env.HOME = home;
process.env.USERPROFILE = home;
delete process.env.ZN_STATS;
const stats = require('../lib/stats');

test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const file = path.join(home, 'future-day.json');
const NOW = new Date('2026-03-10T12:00:00Z');

// Writes a stats file with one day key and returns the number of checks the summary counts for it.
function countedFor(day, now = NOW) {
  fs.writeFileSync(file, JSON.stringify({ version: 1, events: {}, days: { [day]: { 'cli:a': { checked: 7 } } } }));
  const s = stats.summary({ days: 30, now, file });
  return { checked: s.total.checked, since: s.since };
}

test('yesterday counts', () => {
  assert.deepEqual(countedFor('2026-03-09'), { checked: 7, since: '2026-03-09' });
});

test('today counts', () => {
  assert.deepEqual(countedFor('2026-03-10'), { checked: 7, since: '2026-03-10' });
});

test('tomorrow counts: it is inside the one-day slack', () => {
  assert.deepEqual(countedFor('2026-03-11'), { checked: 7, since: '2026-03-11' });
});

test('the day after tomorrow is a future day and does not count', () => {
  assert.deepEqual(countedFor('2026-03-12'), { checked: 0, since: null });
});

test('tomorrow still counts when now is the last second of the UTC day', () => {
  const late = new Date('2026-03-10T23:59:59Z');
  assert.deepEqual(countedFor('2026-03-11', late), { checked: 7, since: '2026-03-11' });
  assert.deepEqual(countedFor('2026-03-12', late), { checked: 0, since: null });
});

test('a day key that is not a date does not count', () => {
  for (const day of ['not-a-day', 'yesterday', 'tomorrow']) {
    assert.deepEqual(countedFor(day), { checked: 0, since: null }, day);
  }
});
