'use strict';
// The error a deadline lookup gives when time runs out: same message and code with a short and a long deadline.
// The resolver here is fake and never answers, so no network is used.
const test = require('node:test');
const assert = require('node:assert');
const { deadlineLookup } = require('../lib/dns-deadline');

const HOST = 'api.example.com';

function silentResolver() {
  return class SilentResolver {
    resolve4() {}
    resolve6() {}
    cancel() {}
  };
}

function timeoutResolver() {
  const fail = (h, cb) => setImmediate(() => cb(Object.assign(new Error('x'), { code: 'ETIMEOUT' })));
  return class TimeoutResolver {
    resolve4(h, cb) { fail(h, cb); }
    resolve6(h, cb) { fail(h, cb); }
    cancel() {}
  };
}

const noFallback = () => assert.fail('no system lookup after a timeout');

function run(lookup, host) {
  return new Promise((resolve) => lookup(host, {}, (err) => resolve(err)));
}

function assertTimeoutError(err, host) {
  assert.ok(err instanceof Error);
  assert.strictEqual(err.message, 'DNS lookup timed out for ' + host);
  assert.strictEqual(err.code, 'ETIMEDOUT');
  assert.strictEqual(err.syscall, 'getaddrinfo');
  assert.strictEqual(err.hostname, host);
}

test('a short deadline gives the timeout message and code', async () => {
  const lk = deadlineLookup(30, { Resolver: silentResolver(), hostsFile: '/nonexistent', lookup: noFallback });
  assertTimeoutError(await run(lk, HOST), HOST);
});

test('a long deadline gives the same message and code', (t) => {
  // The hosts file is read synchronously, so the deadline timer is armed before lk returns.
  // setTimeout is replaced to catch that timer and fire it by hand (mock timers differ across Node versions).
  const armed = [];
  t.mock.method(global, 'setTimeout', (fn, ms) => { armed.push({ fn, ms }); return armed.length; });
  t.mock.method(global, 'clearTimeout', () => {});
  const lk = deadlineLookup(60000, { Resolver: silentResolver(), hostsFile: '/nonexistent', lookup: noFallback });
  let err = null;
  lk(HOST, {}, (e) => { err = e; });
  assert.strictEqual(armed.length, 1, 'one deadline timer');
  assert.strictEqual(armed[0].ms, 60000);
  assert.strictEqual(err, null, 'no error before the deadline');
  armed[0].fn();
  assertTimeoutError(err, HOST);
});

test('the message names the host and not the deadline', async () => {
  const short = await run(deadlineLookup(20, { Resolver: silentResolver(), hostsFile: '/nonexistent', lookup: noFallback }), HOST);
  const long = await run(deadlineLookup(60000, { Resolver: timeoutResolver(), hostsFile: '/nonexistent', lookup: noFallback }), HOST);
  assert.strictEqual(short.message, long.message);
  assert.ok(!/\d/.test(short.message.replace(HOST, '')), 'no number in ' + short.message);
});

test('a resolver timeout before a long deadline gives the same error', async () => {
  const other = 'other.example.test';
  const lk = deadlineLookup(60000, { Resolver: timeoutResolver(), hostsFile: '/nonexistent', lookup: noFallback });
  assertTimeoutError(await run(lk, other), other);
});
