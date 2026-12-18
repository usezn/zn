'use strict';

// The small text helpers of the opt-in canary credentials (lib/canary.js): the folder zn keeps its files in, the
// config check, the alert messages, the fake values and the two files `canary create` writes. Every directory used is
// a temporary one; nothing here touches the real home or the network.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const canary = require('../lib/canary');
const { tempDir } = require('./helpers/tmp');

test('dirFor puts the zn folder inside the given home', (t) => {
  const home = tempDir(t, 'zn-cth-');
  assert.equal(canary.dirFor(home), path.join(home, '.zn'));
});

test('configUnreadable is false without a config and with a readable one', (t) => {
  const znDir = path.join(tempDir(t, 'zn-cth-'), '.zn');
  fs.mkdirSync(znDir);
  assert.ok(!canary.configUnreadable(znDir));
  fs.writeFileSync(path.join(znDir, 'config.json'), JSON.stringify({ hooks: { canaryCredentials: true } }));
  assert.ok(!canary.configUnreadable(znDir));
});

test('configUnreadable is true for a config that is not a JSON object', (t) => {
  const znDir = path.join(tempDir(t, 'zn-cth-'), '.zn');
  fs.mkdirSync(znDir);
  fs.writeFileSync(path.join(znDir, 'config.json'), '{not json');
  assert.equal(canary.configUnreadable(znDir), true);
  fs.writeFileSync(path.join(znDir, 'config.json'), '[]');
  assert.equal(canary.configUnreadable(znDir), true);
});

test('messageFor gives a non-empty high alert for every kind of hit', () => {
  for (const kind of ['file', 'value', 'oversize', 'unscannable', 'deep']) {
    for (const where of ['this call', 'the output']) {
      const msg = canary.messageFor({ kind }, where);
      assert.equal(typeof msg, 'string');
      assert.ok(msg.startsWith('zn: HIGH ALERT: ' + where), kind + ': ' + msg);
    }
  }
  assert.match(canary.messageFor({ kind: 'file' }, 'this call'), /names the zn canary credentials file/);
  assert.match(canary.messageFor({ kind: 'value' }, 'this call'), /carries a value from the zn canary credentials file/);
});

test('newValues returns four marked values and different ones on each call', () => {
  const a = canary.newValues();
  const b = canary.newValues();
  assert.deepEqual(Object.keys(a).sort(), ['apiKey', 'awsKeyId', 'awsSecret', 'dbPassword']);
  for (const key of Object.keys(a)) {
    assert.equal(typeof a[key], 'string');
    assert.match(a[key], /canary_example/i);
    assert.notEqual(a[key], b[key], key);
  }
});

test('newValues uses the random source it is given', () => {
  const zeros = (n) => Buffer.alloc(n);
  assert.deepEqual(canary.newValues(zeros), canary.newValues(zeros));
});

test('canaryText holds every value and only reserved hosts', () => {
  const v = canary.newValues();
  const text = canary.canaryText(v);
  assert.ok(text.length > 0);
  assert.ok(text.endsWith('\n'));
  for (const value of Object.values(v)) assert.ok(text.includes(value), value);
  assert.match(text, /\.invalid:/);
});

test('registryText, saved as REGISTRY_NAME in the zn folder, reads back as the same record', (t) => {
  const home = tempDir(t, 'zn-cth-');
  const znDir = canary.dirFor(home);
  fs.mkdirSync(znDir);
  const file = path.join(home, 'zn-canary', 'credentials.env');
  const v = canary.newValues();
  const text = canary.registryText(file, v);
  assert.ok(text.length > 0);
  const j = JSON.parse(text);
  assert.equal(j.version, 1);
  assert.deepEqual(j.files, [{ path: file, tail: 'zn-canary/credentials.env' }]);
  assert.deepEqual(j.values, [v.awsKeyId, v.awsSecret, v.apiKey, v.dbPassword]);

  assert.equal(canary.REGISTRY_NAME, 'canary.json');
  assert.equal(canary.registryFile(znDir), path.join(znDir, canary.REGISTRY_NAME));
  fs.writeFileSync(path.join(znDir, canary.REGISTRY_NAME), text);
  const reg = canary.readRegistry(znDir);
  assert.deepEqual(reg.files, j.files);
  assert.deepEqual(reg.values, j.values);
});

test('registryText keeps the folders it was told it made', () => {
  const made = [path.join('example', 'zn-canary')];
  const j = JSON.parse(canary.registryText(path.join('example', 'zn-canary', 'credentials.env'), canary.newValues(), made));
  assert.deepEqual(j.files[0].madeDirs, made);
  const none = JSON.parse(canary.registryText(path.join('example', 'zn-canary', 'credentials.env'), canary.newValues(), []));
  assert.equal('madeDirs' in none.files[0], false);
});
