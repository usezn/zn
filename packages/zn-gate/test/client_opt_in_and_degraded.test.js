'use strict';

// Which settings count as the person's explicit opt-in to the cloud check, and which fields of a cloud answer mark it
// degraded. The opt-in is read through isCloudEnabled() (no marker) and usesStoredKey() (with a marker); the degraded
// fields through analyze() against a local HTTP server that stands in for the gate. Fake keys, a temporary ZN_HOME.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

const { analyze, isCloudEnabled, usesStoredKey } = require('../lib/client');

const KEY = 'zn_test_' + 'f00dfeedf00dfeedf00dfeed';
const TEXT = 'The meeting notes list the agenda for next week.';
const ENV_NAMES = ['ZN_HOME', 'ZN_CLOUD', 'ZN_API_KEY', 'ZN_API_URL', 'ZN_LOCAL_ONLY', 'ZN_LONG_INPUT'];

function withEnv(t, env) {
  const saved = {};
  for (const n of ENV_NAMES) { saved[n] = process.env[n]; delete process.env[n]; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-optin-degraded-'));
  process.env.ZN_HOME = home;
  Object.assign(process.env, env);
  t.after(() => {
    for (const n of ENV_NAMES) {
      if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n];
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
}

function writeMarker() {
  const cloud = { store: 'keychain', connectedAt: '2026-01-01T00:00:00.000Z', last4: 'abcd' };
  fs.writeFileSync(path.join(process.env.ZN_HOME, 'config.json'), JSON.stringify({ cloud }));
}

// --- explicit opt-in ---------------------------------------------------------------------------------------------

test('a usable key in the apiKey option with ZN_CLOUD=1 counts as opt-in', (t) => {
  withEnv(t, { ZN_CLOUD: '1' });
  assert.equal(isCloudEnabled({ apiKey: KEY }), true);
  assert.equal(isCloudEnabled({ apiKey: '  ' + KEY + '  ' }), true, 'surrounding spaces are trimmed');
  writeMarker();
  assert.equal(usesStoredKey({ apiKey: KEY }), false);
});

test('a usable key in ZN_API_KEY with ZN_CLOUD=1 counts as opt-in', (t) => {
  withEnv(t, { ZN_CLOUD: '1', ZN_API_KEY: KEY });
  assert.equal(isCloudEnabled(), true);
  assert.equal(isCloudEnabled({}), true);
  writeMarker();
  assert.equal(usesStoredKey({}), false);
});

test('ZN_CLOUD set to anything other than "1" is off, even with a usable key', (t) => {
  withEnv(t, { ZN_API_KEY: KEY });
  for (const v of ['0', 'true', 'yes', 'on', ' 1', '1 ', '']) {
    process.env.ZN_CLOUD = v;
    assert.equal(isCloudEnabled({ apiKey: KEY }), false, JSON.stringify(v));
  }
  delete process.env.ZN_CLOUD;
  assert.equal(isCloudEnabled({ apiKey: KEY }), false, 'ZN_CLOUD unset');
});

test('storedOnly turns the explicit opt-in off: only the marker counts', (t) => {
  withEnv(t, { ZN_CLOUD: '1', ZN_API_KEY: KEY });
  assert.equal(isCloudEnabled({ storedOnly: true }), false);
  assert.equal(isCloudEnabled({ storedOnly: true, apiKey: KEY }), false);
  writeMarker();
  assert.equal(usesStoredKey({ storedOnly: true, apiKey: KEY }), true);
});

test('a key that cannot be a key with ZN_CLOUD=1 is not an opt-in', (t) => {
  withEnv(t, { ZN_CLOUD: '1' });
  for (const k of ['short', '${ZN_API_KEY}', '   ', 'key with spaces in it']) {
    assert.equal(isCloudEnabled({ apiKey: k }), false, JSON.stringify(k));
  }
});

// --- degraded fields ---------------------------------------------------------------------------------------------

// Answers every request with `reply`, in memory: no socket is opened.
const realRequest = https.request;
function stubGate(t, reply) {
  https.request = (url, opts, onResponse) => {
    const req = new EventEmitter();
    req.write = () => {}; req.destroy = () => {}; req.setTimeout = () => {};
    req.end = () => setImmediate(() => {
      const res = new EventEmitter();
      res.statusCode = 200;
      onResponse(res);
      res.emit('data', JSON.stringify(reply));
      res.emit('end');
    });
    return req;
  };
  t.after(() => { https.request = realRequest; });
}

async function ask(t, reply) {
  stubGate(t, reply);
  return analyze(TEXT, { apiKey: KEY, apiUrl: 'https://gate.example.invalid/v30/analyze' });
}

test('a degraded answer adds exactly two fields: degraded and degraded_reason', async (t) => {
  withEnv(t, { ZN_CLOUD: '1' });
  const base = { verdict: 'allow', confidence: 0.2, rule: 'none' };
  const normal = await ask(t, { ...base, decided_by: 'ml' });
  const degraded = await ask(t, { ...base, decided_by: '  ML-Error-timeout  ' });
  const added = Object.keys(degraded).filter((k) => !(k in normal)).sort();
  assert.deepEqual(added, ['degraded', 'degraded_reason']);
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.degraded_reason, 'model unavailable, rules only');
});

test('a degraded answer overrides degraded fields sent by the gate itself', async (t) => {
  withEnv(t, { ZN_CLOUD: '1' });
  const one = await ask(t, { verdict: 'allow', confidence: 0.2, rule: 'none', decided_by: 'ml-error', degraded: false });
  assert.equal(one.degraded, true);
  assert.equal(one.degraded_reason, 'model unavailable, rules only');
  const two = await ask(t, { verdict: 'allow', confidence: 0.2, rule: 'none', decided_by: 'ml-error', degraded: false, degraded_reason: 'other' });
  assert.equal(two.degraded, true);
  assert.equal(two.degraded_reason, 'model unavailable, rules only');
});

test('an answer whose decided_by is not a string, or does not start with ml-error, adds no degraded field', async (t) => {
  withEnv(t, { ZN_CLOUD: '1' });
  for (const decidedBy of [null, 42, ['ml-error'], { v: 'ml-error' }, 'rules ml-error', 'mlerror']) {
    const r = await ask(t, { verdict: 'allow', confidence: 0.01, rule: 'none', decided_by: decidedBy });
    assert.equal(r.mode, 'hybrid-cloud', JSON.stringify(decidedBy));
    assert.equal('degraded' in r, false, JSON.stringify(decidedBy));
    assert.equal('degraded_reason' in r, false, JSON.stringify(decidedBy));
  }
});
