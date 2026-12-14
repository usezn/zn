'use strict';
// The one-line hint after a failed cloud call, for the answers not covered in cloud_failure_warning.test.js,
// and the note printed when zn-gate is connected but no key is stored.
// A stubbed http.request stands in for the gate and a fake keychain stands in for the system one: nothing leaves the machine.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cloudKey = require('../lib/cloud-key');
const { EventEmitter } = require('events');
const { analyze } = require('../lib/client');

const KEY = 'zn_test_' + 'a1b2c3d4e5f6a7b8c9d0e1f2';
// Neutral text: no local rule fires on it.
const TEXT = 'The quarterly report lists the shipping dates for each warehouse.';
const TAIL = ' The local rules were used instead, so the text was checked on this machine only.';
const ENV_VARS = ['ZN_HOME', 'ZN_VERBOSE', 'ZN_CLOUD', 'ZN_API_KEY', 'ZN_API_URL', 'ZN_LOCAL_ONLY'];

// Replaces http.request for one test: the request either gets an answer with this status and body,
// or fails with this error before any answer. Returns the list of requests made.
function fakeGate(t, { status, body = '', error } = {}) {
  const real = http.request;
  const seen = [];
  http.request = (url, opts, onResponse) => {
    seen.push(String(url));
    const req = new EventEmitter();
    req.write = () => {}; req.destroy = () => {}; req.setTimeout = () => {};
    req.end = () => setImmediate(() => {
      if (error) { req.emit('error', error); return; }
      const res = new EventEmitter();
      res.statusCode = status;
      onResponse(res);
      res.emit('data', body);
      res.emit('end');
    });
    return req;
  };
  t.after(() => { http.request = real; });
  return seen;
}

const URL_TEST = 'http://127.0.0.1:9/v30/analyze';

// Runs fn with a clean environment, an empty ZN_HOME and stderr captured; returns fn's result and the stderr lines.
async function withEnv(t, env, fn) {
  const saved = Object.fromEntries(ENV_VARS.map((k) => [k, process.env[k]]));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-hints-'));
  for (const k of ENV_VARS) delete process.env[k];
  Object.assign(process.env, { ZN_HOME: home }, env);
  const write = process.stderr.write;
  let captured = '';
  process.stderr.write = (chunk) => { captured += String(chunk); return true; };
  t.after(() => {
    process.stderr.write = write;
    cloudKey._use(null);
    for (const k of ENV_VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    fs.rmSync(home, { recursive: true, force: true });
  });
  let out;
  try {
    out = await fn(home);
  } finally {
    process.stderr.write = write;
  }
  return { out, lines: captured.split('\n').filter(Boolean) };
}

async function cloudWarnings(t) {
  const { out, lines } = await withEnv(t, { ZN_VERBOSE: '1', ZN_CLOUD: '1' },
    () => analyze(TEXT, { apiKey: KEY, apiUrl: URL_TEST }));
  return { r: out, warnings: lines.filter((l) => l.startsWith('[zn-gate] Warning: Cloud gate error')) };
}

test('a 429 answer says the service answered with an error and to try again later', async (t) => {
  const seen = fakeGate(t, { status: 429, body: 'slow down' });
  const { r, warnings } = await cloudWarnings(t);
  assert.equal(seen.length, 1);
  assert.equal(r.mode, 'oss-local');
  assert.equal(r.fallback, true);
  assert.deepEqual(warnings, [
    '[zn-gate] Warning: Cloud gate error (Gateway responded with HTTP 429: slow down). ' +
    'The cloud service answered with an error (HTTP 429): try again later.' + TAIL,
  ]);
});

test('a 500 answer says the service answered with an error and to try again later', async (t) => {
  fakeGate(t, { status: 500, body: 'oops' });
  const { r, warnings } = await cloudWarnings(t);
  assert.equal(r.mode, 'oss-local');
  assert.deepEqual(warnings, [
    '[zn-gate] Warning: Cloud gate error (Gateway responded with HTTP 500: oops). ' +
    'The cloud service answered with an error (HTTP 500): try again later.' + TAIL,
  ]);
});

test('a network error with no HTTP status says the service could not be reached', async (t) => {
  fakeGate(t, { error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
  const { r, warnings } = await cloudWarnings(t);
  assert.equal(r.mode, 'oss-local');
  assert.equal(r.cloud_error, 'socket hang up');
  assert.deepEqual(warnings, [
    '[zn-gate] Warning: Cloud gate error (socket hang up). ' +
    'The cloud service could not be reached: check your network connection and ZN_API_URL.' + TAIL,
  ]);
});

test('connected with an empty key store: one note, local rules only, nothing sent', async (t) => {
  const seen = fakeGate(t, { status: 200, body: '{"verdict":"allow"}' });
  const { out, lines } = await withEnv(t, {}, async (home) => {
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ cloud: { store: 'keychain', last4: 'abcd' } }));
    const impl = { store: () => {}, load: () => null, remove: () => true };
    cloudKey._use({ native: { name: 'fake', slot: { service: 'zn-cloud', account: 'cloud-api-key' }, impl }, vault: { isUnlocked: async () => false } });
    return [await analyze(TEXT), await analyze(TEXT)];
  });
  for (const r of out) {
    assert.equal(r.mode, 'oss-local');
    assert.equal(r.fallback, true);
    assert.equal(r.cloud_error, 'no API key available (run zn-gate status)');
  }
  assert.equal(seen.length, 0);
  // Shown once per process, even after a second call.
  assert.deepEqual(lines, [
    '[zn-gate] Connected, but the saved key is not readable (or does not match the marker), so prompts are checked locally only. Run zn-gate status.',
  ]);
});
