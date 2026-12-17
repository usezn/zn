'use strict';
// TOML 1.0 constructs that a stricter reader wrongly refused: sub-tables under dotted-key tables, and 64-bit integers.
// What the format forbids is still refused. Fictitious values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseToml } = require('../lib/audit/parse');

const ok = (src) => parseToml(src).data;
const refused = (src) => assert.throws(() => parseToml(src), (e) => e instanceof Error && typeof e.line === 'number', src);

test('TOML: a [header] may add a sub-table under a table that dotted keys made', () => {
  const d = ok('[fruit]\napple.color = "red"\napple.taste.sweet = true\n\n[fruit.apple.texture]\nsmooth = true\n');
  assert.equal(d.fruit.apple.color, 'red');
  assert.equal(d.fruit.apple.taste.sweet, true);
  assert.equal(d.fruit.apple.texture.smooth, true);
});

test('TOML: a sub-table under a dotted-key table in the root, and a deeper one', () => {
  const d = ok('a.b.c = 1\n[a.b.d]\ne = 2\n[a.b.d.f]\ng = 3\n');
  assert.equal(d.a.b.c, 1);
  assert.equal(d.a.b.d.e, 2);
  assert.equal(d.a.b.d.f.g, 3);
});

test('TOML: a hook switched off in a sub-table under a dotted-key table is read', () => {
  const d = ok('[hooks]\nstate.x = 1\n[hooks.state.k]\nenabled = false\n');
  assert.equal(d.hooks.state.k.enabled, false);
});

test('TOML: a [header] that is itself a table made by dotted keys is still refused', () => {
  refused('[fruit]\napple.color = "red"\n[fruit.apple]\nsmooth = true\n');
  refused('[fruit]\napple.taste.sweet = true\n[fruit.apple.taste]\nx = 1\n');
  refused('a.b = 1\n[a]\nc = 2\n');
});

test('TOML: dotted keys still cannot reopen a table a [header] made, and a sub-table cannot extend a value or inline table', () => {
  refused('[a.b]\nx = 1\n[a]\nb.y = 2\n');
  refused('a.b = 1\n[a.b.c]\nx = 1\n');
  refused('a = { b.c = 1 }\n[a.b.d]\nx = 1\n');
  refused('[x]\ny.z = 1\n[x.y.z.w]\nq = 1\n');
});

test('TOML: 64-bit signed integers are accepted, in every base', () => {
  const d = ok('a = 9223372036854775807\nb = -9223372036854775808\nc = 9_007_199_254_740_993\nd = 0x7FFFFFFFFFFFFFFF\ne = 0o777777777777777777777\nf = 0b' + '1'.repeat(63) + '\ng = +9223372036854775807\n');
  assert.equal(d.a, 9223372036854775807n);
  assert.equal(d.b, -9223372036854775808n);
  assert.equal(d.c, 9007199254740993n);
  assert.equal(d.d, 9223372036854775807n);
  assert.equal(d.e, 9223372036854775807n);
  assert.equal(d.f, 9223372036854775807n);
  assert.equal(d.g, 9223372036854775807n);
  for (const k of 'abcdefg') assert.equal(typeof d[k], 'bigint', k);
});

test('TOML: the limits of the safe range stay Numbers, one step past them is an exact BigInt', () => {
  const d = ok('a = 9007199254740991\nb = -9007199254740991\nc = 9007199254740992\nd = -9007199254740992\n');
  assert.equal(d.a, 9007199254740991);
  assert.equal(d.b, -9007199254740991);
  assert.equal(d.c, 9007199254740992n);
  assert.equal(d.d, -9007199254740992n);
});

test('TOML: the 64-bit limits come back exactly, as the text of the value', () => {
  const d = ok('max = 9223372036854775807\nmin = -9223372036854775808\nodd = 9223372036854775805\n');
  assert.equal(String(d.max), '9223372036854775807');
  assert.equal(String(d.min), '-9223372036854775808');
  assert.equal(String(d.odd), '9223372036854775805');
  assert.equal(BigInt.asIntN(64, d.max), d.max);
  assert.equal(BigInt.asIntN(64, d.min), d.min);
});

test('TOML: small integers stay exact', () => {
  const d = ok('a = 9007199254740991\nb = -42\nc = 0\nd = 0xff\n');
  assert.deepEqual([d.a, d.b, d.c, d.d], [9007199254740991, -42, 0, 255]);
});

test('TOML: an integer beyond 64 bits is refused, with its line', () => {
  for (const src of ['a = 9223372036854775808\n', 'a = -9223372036854775809\n', 'a = 0x8000000000000000\n', 'a = 18446744073709551616\n', 'a = 0b1' + '0'.repeat(64) + '\n']) refused(src);
  assert.throws(() => parseToml('x = 1\na = 9223372036854775808\n'), (e) => e.line === 2);
});

test('TOML: a big integer inside an MCP entry is hashed exactly by the baseline (no throw), and neighbouring integers differ', (t) => {
  const fs = require('fs');
  const path = require('path');
  const { extractSurface } = require('../lib/audit/baseline');
  const { tempDir } = require('./helpers/tmp');
  const surface = (n) => {
    const dir = tempDir(t, 'zn-toml-big-');
    fs.mkdirSync(path.join(dir, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.codex', 'config.toml'), '[mcp_servers.docs]\ncommand = "node"\nargs = ["a.js"]\nlimit = ' + n + '\n');
    return extractSurface(dir);
  };
  const key = '.codex/config.toml#mcp:docs';
  const a = surface('9223372036854775807');
  const b = surface('9223372036854775806');
  const s = surface('"9223372036854775807"');
  assert.match(a[key], /^[0-9a-f]{64}$/);
  assert.notEqual(a[key], b[key]);
  assert.notEqual(a[key], s[key]);
  assert.equal(a[key], surface('9223372036854775807')[key]);
});

test('TOML: a big integer next to a hook switch, in the check readers, does not break them', () => {
  const d = ok('big = 9223372036854775807\n[hooks.state."f:pre_tool_use:0:0"]\nenabled = false\nn = -9223372036854775808\n');
  assert.equal(d.hooks.state['f:pre_tool_use:0:0'].enabled, false);
  assert.equal(d.big, 9223372036854775807n);
  assert.equal(JSON.stringify(d, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).includes('9223372036854775807'), true);
});
