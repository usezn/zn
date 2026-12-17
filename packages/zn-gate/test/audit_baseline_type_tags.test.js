'use strict';
// The hash of a baseline entry tells values of different types apart, and a baseline saved by an older zn-gate still compares.
// Fictitious values only.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const bl = require('../lib/audit/baseline');
const { audit } = require('../lib/audit');
const { parseToml } = require('../lib/audit/parse');
const { tempDir } = require('./helpers/tmp');

const { shaV1, shaV2 } = bl._internal;

test('baseline hash: values of different types never share a hash', () => {
  assert.notEqual(shaV2({ bigint: '1' }), shaV2(1n));
  assert.notEqual(shaV2(1), shaV2(1n));
  assert.notEqual(shaV2('1'), shaV2(1));
  assert.notEqual(shaV2('1'), shaV2(1n));
  assert.notEqual(shaV2(true), shaV2('true'));
  assert.notEqual(shaV2(null), shaV2('null'));
  assert.notEqual(shaV2(['a']), shaV2({ 0: 'a' }));
  assert.notEqual(shaV2({}), shaV2([]));
  assert.notEqual(shaV2(['s', 'x']), shaV2('x'));
  assert.notEqual(shaV2({ a: { b: 1 } }), shaV2({ 'a': { b: '1' } }));
});

test('baseline hash: the order of keys does not change it, and equal values hash equally', () => {
  assert.equal(shaV2({ a: 1, b: { c: 2n, d: [1, 'x'] } }), shaV2({ b: { d: [1, 'x'], c: 2n }, a: 1 }));
  assert.equal(shaV2(9223372036854775807n), shaV2(9223372036854775807n));
  assert.notEqual(shaV2(9223372036854775807n), shaV2(9223372036854775806n));
});

function surface(t, toml, opts) {
  const dir = tempDir(t, 'zn-tag-');
  fs.mkdirSync(path.join(dir, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.codex', 'config.toml'), toml);
  return { dir, s: bl.extractSurface(dir, opts) };
}
const KEY = '.codex/config.toml#mcp:docs';
const mcp = (extra) => '[mcp_servers.docs]\ncommand = "node"\nargs = ["a.js"]\n' + extra + '\n';

test('baseline: an inline table that looks like the old encoding of an integer is a different entry', (t) => {
  const big = surface(t, mcp('limit = 9223372036854775807')).s[KEY];
  const lookalike = surface(t, mcp('limit = { bigint = "9223372036854775807" }')).s[KEY];
  assert.notEqual(big, lookalike);
  assert.notEqual(surface(t, mcp('limit = "9223372036854775807"')).s[KEY], big);
});

test('baseline: a new baseline is saved as version 2, and a version 1 baseline is still compared with version 1 hashes', (t) => {
  const home = tempDir(t, 'zn-home-');
  const { dir, s } = surface(t, mcp('limit = 5'));
  const file = bl.saveBaseline(home, dir, s);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 2);
  assert.equal(bl.loadBaselineFile(home, dir).version, 2);
  // A baseline written by the older zn-gate: version 1, hashes of the plain JSON form.
  const old = bl.extractSurface(dir, { hashVersion: 1 });
  assert.notEqual(old[KEY], s[KEY], 'the two formats differ');
  fs.writeFileSync(file, JSON.stringify({ version: 1, approved_at: new Date().toISOString(), entries: old }));
  assert.equal(bl.loadBaselineFile(home, dir).version, 1);
  const zna023 = () => audit({ root: dir, agents: ['all'], env: {}, baselineHome: home }).findings.filter((f) => f.id === 'ZNA023');
  assert.deepEqual(zna023(), [], 'an update alone does not report the entry as changed');
  fs.writeFileSync(path.join(dir, '.codex', 'config.toml'), mcp('limit = 6'));
  const f = zna023();
  assert.equal(f.length, 1, 'a real change is still reported against a version 1 baseline');
  assert.match(f[0].detail, /docs/);
});

test('baseline: a version 1 hash of the same value is what the older zn-gate wrote', () => {
  assert.equal(shaV1({ a: 1 }), require('crypto').createHash('sha256').update('{"a":1}').digest('hex'));
  assert.equal(shaV1(5n), shaV1(5));
  assert.equal(shaV1(9007199254740993n), shaV1(9007199254740992));
  assert.deepEqual(parseToml('a = 1\n').data.a, 1);
});

test('baseline: a version 1 entry with 64-bit integers has the hash the previous release (v1.18.0) computed', (t) => {
  // The expected hash was computed by running the lib of the v1.18.0 package over this very file; that release read
  // each integer as a Number (9007199254740993 as 9007199254740992) and hashed it.
  const toml = '[mcp_servers.docs]\ncommand = "node"\nargs = ["a.js"]\nlimit = 9007199254740993\nbig = 9223372036854775807\n'
    + 'neg = -9223372036854775808\nhex = 0x7FFFFFFFFFFFFFFF\nsmall = 5\n';
  const { s } = surface(t, toml, { hashVersion: 1 });
  assert.equal(s[KEY], 'bda9c3a26b18a049b7096763eb25d6a087607daae5568c96912c9e4b6af5e2a7');
  // And a baseline of that release still compares as unchanged after the update.
  const home = tempDir(t, 'zn-home-');
  const { dir } = surface(t, toml);
  fs.mkdirSync(path.dirname(bl.baselinePath(home, dir)), { recursive: true });
  fs.writeFileSync(bl.baselinePath(home, dir), JSON.stringify({ version: 1, approved_at: new Date().toISOString(), entries: { [KEY]: 'bda9c3a26b18a049b7096763eb25d6a087607daae5568c96912c9e4b6af5e2a7' } }));
  const zna023 = audit({ root: dir, agents: ['all'], env: {}, baselineHome: home }).findings.filter((f) => f.id === 'ZNA023');
  assert.deepEqual(zna023, []);
});
