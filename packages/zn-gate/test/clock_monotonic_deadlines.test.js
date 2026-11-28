'use strict';
// Deadlines run on a monotonic clock: a wall clock set back while a wait is running must not stretch it.
// Invented host names only; no network is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { deadlineLookup } = require('../lib/dns-deadline');
const { raceDeadline, DEADLINE } = require('../lib/hooks/runner');

const TWO_HOURS_MS = 2 * 3600 * 1000;

// Runs fn with Date.now() reading `ms` earlier than the real wall clock, as after an NTP step back.
function clockSetBack(ms, fn) {
  const real = Date.now;
  Date.now = () => real() - ms;
  try {
    return fn();
  } finally {
    Date.now = real;
  }
}

test('a hook deadline fires on its own schedule when the wall clock is set back two hours', async () => {
  const never = new Promise(() => {});
  const started = performance.now();
  const res = await clockSetBack(TWO_HOURS_MS, () => raceDeadline(never, performance.now() + 150));
  assert.equal(res, DEADLINE);
  assert.ok(performance.now() - started < 5000, 'the wait is about 150 ms, not two hours');
});

test('a DNS budget ends on time when the wall clock is set back during the lookup', async () => {
  const silent = class {
    constructor() { this.timers = []; }
    resolve4(h, cb) { this.timers.push(setTimeout(() => cb(Object.assign(new Error('x'), { code: 'ETIMEOUT' })), 20000)); }
    resolve6(h, cb) { this.timers.push(setTimeout(() => cb(Object.assign(new Error('x'), { code: 'ETIMEOUT' })), 20000)); }
    cancel() { this.timers.forEach(clearTimeout); }
  };
  const lookup = deadlineLookup(200, { Resolver: silent, hostsFile: '/nonexistent' });
  const started = performance.now();
  const err = await clockSetBack(TWO_HOURS_MS, () => new Promise((resolve) => {
    lookup('api.example.com', {}, (e) => resolve(e));
  }));
  assert.ok(err, 'the lookup gives up');
  assert.ok(performance.now() - started < 5000, 'the budget is 200 ms, not two hours');
});
