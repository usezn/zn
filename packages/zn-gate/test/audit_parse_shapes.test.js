'use strict';
// Shapes of config text that lib/audit/parse.js (the JSONC and TOML readers behind
// `zn-gate audit` and the editor config checks) reads or refuses. The "known gap" cases pin what the
// reader does today where it differs from the format, so any change in behaviour (a fix or a regression) fails
// them and must be updated on purpose. Fictitious values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseToml, parseJsonc } = require('../lib/audit/parse');

const ok = (src) => parseToml(src).data;
const plain = (o) => JSON.parse(JSON.stringify(o));
const refused = (src) => assert.throws(() => parseToml(src), (e) => e instanceof Error);

/* ------------------------------ TOML: shapes read correctly ------------------------------ */

test('TOML: CRLF line endings read like LF, line numbers match', () => {
  const { data, lines } = parseToml('a = 1\r\nb = "x"\r\n[t]\r\nc = true\r\nd = [\r\n 1,\r\n 2\r\n]\r\n');
  assert.deepEqual(plain(data), { a: 1, b: 'x', t: { c: true, d: [1, 2] } });
  assert.equal(lines['t.c'], 4);
  assert.equal(lines['t.d'], 5);
  assert.throws(() => parseToml('a = 1\r\nb = 2\r\nc = bad bad\r\n'), (e) => e.line === 3);
});

test('TOML: a multi-line string keeps its CRLF and counts its lines', () => {
  assert.equal(ok('a = """x\r\ny"""\r\n').a, 'x\r\ny');
  assert.throws(() => parseToml('a = """x\ny\nz"""\nb = bad bad\n'), (e) => e.line === 4);
});

test('TOML: one leading BOM is skipped, a BOM anywhere else is refused', () => {
  assert.deepEqual(plain(ok('\ufeffa = 1\n')), { a: 1 });
  refused('a = 1\n\ufeffb = 2\n');
  refused('\ufeff\ufeffa = 1\n');
});

test('TOML: a lone CR is not a line ending', () => {
  refused('a = 1\rb = 2\n');
});

test('TOML: reserved keys are refused in every key position', () => {
  for (const src of ['"__proto__" = 1\n', '[a.__proto__]\nx = 1\n', 'a = { constructor = 1 }\n', '[[prototype]]\nx = 1\n', 'a.b.constructor = 1\n']) {
    assert.throws(() => parseToml(src), /reserved key/, src);
  }
  assert.equal(ok('a = "__proto__"\n').a, '__proto__', 'as a value it is only text');
});

test('TOML: values that are not TOML are refused', () => {
  for (const src of ['a = \n', 'a =', 'a = True\n', 'a = truex\n', 'a = 12abc\n', 'a = 1.2.3\n', 'a = +\n', 'a = 1e\n', 'a = Infinity\n',
    'a = [1,,2]\n', 'a = [,1]\n', 'a = 1 2\n', 'a = "x" "y"\n', 'a = 1 [b]\n', '[a] x\n', '[]\n', '[[a] ]\n', 'é = 1\n', 'a = 07:xx\n']) {
    refused(src);
  }
});

test('TOML: arrays, inline tables and keys that editor config files use', () => {
  const d = plain(ok([
    'true = 1', '1234 = 2', '"" = 3', 'a . b = 4', '[ x . y ]', 'k = [1, "s", true,]', 'i = {p = 1, "q.r" = 2}',
    '[hooks.state."/example/hooks.json:pre_tool_use:0:0"]', 'enabled = false',
    '[[arr]]', 'n = 1', '[arr.sub]', 'm = 2', '[[arr]]', 'n = 3',
  ].join('\n')));
  assert.equal(d.true, 1);
  assert.equal(d['1234'], 2);
  assert.equal(d[''], 3);
  assert.equal(d.a.b, 4);
  assert.deepEqual(d.x.y.k, [1, 's', true]);
  assert.equal(d.x.y.i['q.r'], 2);
  assert.equal(d.hooks.state['/example/hooks.json:pre_tool_use:0:0'].enabled, false);
  assert.deepEqual(d.arr, [{ n: 1, sub: { m: 2 } }, { n: 3 }]);
});

test('TOML: numbers in the forms the format allows', () => {
  const d = ok('a = +1_000\nb = 0xDEAD_BEEF\nc = 0o17\nd = 0b11\ne = 5e+22\nf = -0.5\ng = +inf\nh = -inf\n');
  assert.equal(d.a, 1000);
  assert.equal(d.b, 0xdeadbeef);
  assert.equal(d.c, 15);
  assert.equal(d.d, 3);
  assert.equal(d.e, 5e22);
  assert.equal(d.f, -0.5);
  assert.equal(d.g, Infinity);
  assert.equal(d.h, -Infinity);
});

test('TOML: date-times are kept as text, space or T between date and time', () => {
  const d = ok('a = 1979-05-27T07:32:00Z\nb = 1979-05-27 07:32:00\nc = 07:32:00\nd = 1979-05-27t07:32:00z\ne = 1979-05-27T00:32:00.999999-07:00\n');
  assert.equal(d.a, '1979-05-27T07:32:00Z');
  assert.equal(d.b, '1979-05-27 07:32:00');
  assert.equal(d.c, '07:32:00');
  assert.equal(d.d, '1979-05-27t07:32:00z');
  assert.equal(d.e, '1979-05-27T00:32:00.999999-07:00');
});

test('TOML: quotes next to the closing delimiter of a multi-line string', () => {
  assert.equal(ok('a = """x""""\n').a, 'x"');
  assert.equal(ok('a = """x"""""\n').a, 'x""');
  assert.equal(ok('a = """x\\""""\n').a, 'x"');
  refused('a = """x""""""\n');
  assert.equal(ok("a = '''x'''''\n").a, 'x\'\'');
});

test('TOML: unterminated strings and a bad \\U escape are refused', () => {
  for (const src of ['a = "x\n', "a = 'x\n", 'a = """x\n', "a = '''x\n", 'a = "x\\', 'a = "\\u00zz"\n', 'a = "\\u00"\n']) refused(src);
  assert.throws(() => parseToml('a = "\\U00110000"\n'), Error, 'out of range code point');
});

test('TOML: nesting far deeper than any config is refused as an Error, not a crash', () => {
  assert.throws(() => parseToml('a = ' + '['.repeat(20000) + ']'.repeat(20000) + '\n'), Error);
  assert.throws(() => parseToml('a = ' + '{b='.repeat(20000) + '1' + '}'.repeat(20000) + '\n'), Error);
  // Long dotted keys are not recursion: they read.
  const key = Array.from({ length: 2000 }, (_, i) => 'k' + i).join('.');
  assert.doesNotThrow(() => parseToml(key + ' = 1\n'));
});

/* ------------------------------ TOML: known gaps (current behaviour pinned) ------------------------------
   Each case below asserts what the reader does TODAY, so a fix or a regression fails the test and has to be
   updated on purpose. Every case here is changed by PR #1563 (fix/audit-toml-multiline-strings): when it merges,
   flip the assertion to the "#1563:" behaviour named in the test title. Cases marked SECURITY let a later line
   silently change an earlier setting (for example a hook flag), which is what an audit must not miss. */

test('TOML known gap: \\u, \\U, \\r, \\b and \\f in a multi-line basic string stay as backslash text (#1563: decoded)', () => {
  assert.equal(ok('a = """x\\u0041y"""\n').a, 'x\\u0041y');
  assert.equal(ok('a = """x\\U00000041y"""\n').a, 'x\\U00000041y');
  assert.equal(ok('a = """x\\ry"""\n').a, 'x\\ry');
  assert.equal(ok('a = """x\\by"""\n').a, 'x\\by');
  assert.equal(ok('a = """x\\fy"""\n').a, 'x\\fy');
});

test('TOML known gap: single-line and multi-line basic strings disagree on \\u0041 (#1563: both give A)', () => {
  const d = ok('a = "\\u0041"\nb = """\\u0041"""\n');
  assert.equal(d.a, 'A');
  assert.equal(d.b, '\\u0041');
});

test('TOML known gap: a line-ending backslash followed by spaces is kept as text (#1563: continuation, gives xy)', () => {
  assert.equal(ok('a = """x\\ \n   y"""\n').a, 'x\\ \n   y');
});

test('TOML known gap: an escaped quote before the closing quotes ends the string early and is refused (#1563: reads a""" b)', () => {
  refused('a = """a\\""" b"""\n');
});

test('TOML known gap: a backslash-newline in a single-line basic string is accepted as a newline (#1563: refused)', () => {
  assert.equal(ok('a = "x\\\ny"\n').a, 'x\ny');
});

test('TOML known gap: the error line after a backslash-newline inside a basic string is one short (#1563: refused earlier, line 1)', () => {
  assert.throws(() => parseToml('a = "x\\\ny"\nb = 1\nc = bad bad\n'), (e) => e.line === 3);
});

test('TOML known gap SECURITY: a duplicate key is accepted and the last value wins silently (#1563: refused)', () => {
  assert.deepEqual(plain(ok('a = 1\na = 2\n')), { a: 2 });
  assert.deepEqual(plain(ok('a.b = 1\na.b = 2\n')), { a: { b: 2 } });
  assert.deepEqual(plain(ok('a = 1\n"a" = 2\n')), { a: 2 });
  assert.deepEqual(plain(ok('a = {x = 1, x = 2}\n')), { a: { x: 2 } });
  // Example of the risk: a later line turns an earlier setting back on without any error.
  assert.equal(ok('[hooks.state."/example/hooks.json:pre_tool_use:0:0"]\nenabled = false\nenabled = true\n').hooks.state['/example/hooks.json:pre_tool_use:0:0'].enabled, true);
});

test('TOML known gap SECURITY: a table defined twice merges, and a table over a value replaces it (#1563: refused)', () => {
  assert.deepEqual(plain(ok('[a]\nx = 1\n[a]\ny = 2\n')), { a: { x: 1, y: 2 } });
  assert.deepEqual(plain(ok('a = 1\n[a]\nx = 1\n')), { a: { x: 1 } });
  assert.deepEqual(plain(ok('a = 1\na.b = 2\n')), { a: { b: 2 } });
  assert.deepEqual(plain(ok('a.b = 1\n[a]\nc = 2\n')), { a: { b: 1, c: 2 } });
  // Example of the risk: a second [h] header overrides the first one's flag with no error.
  assert.equal(ok('[h]\nenabled = false\n[h]\nenabled = true\n').h.enabled, true);
});

test('TOML known gap: an inline table and a static array can be extended later (#1563: refused)', () => {
  assert.deepEqual(plain(ok('a = {x = 1}\n[a]\ny = 2\n')), { a: { x: 1, y: 2 } });
  assert.deepEqual(plain(ok('a = [1]\n[[a]]\nx = 1\n')), { a: [1, { x: 1 }] });
  assert.deepEqual(plain(ok('[a.b]\ny = 1\n[[a]]\nx = 2\n')), { a: [{ x: 2 }] });
});

test('TOML known gap: leading zeros, stray underscores and bare dots read as numbers (#1563: refused)', () => {
  assert.deepEqual(plain(ok('a = 012\n')), { a: 12 });
  assert.deepEqual(plain(ok('a = 1__0\n')), { a: 10 });
  assert.deepEqual(plain(ok('a = 1_\n')), { a: 1 });
  assert.deepEqual(plain(ok('a = 0x_f\n')), { a: 15 });
  assert.deepEqual(plain(ok('a = 1.\n')), { a: 1 });
  assert.deepEqual(plain(ok('a = .5\n')), { a: 0.5 });
});

test('TOML known gap: an integer beyond 64 bits loses precision (#1563: refused)', () => {
  assert.equal(ok('a = 9223372036854775808\n').a, 9223372036854776000);
});

test('TOML known gap: a date that is not a date, or has trailing text, is kept as text (#1563: refused)', () => {
  assert.equal(ok('a = 9999-99-99\n').a, '9999-99-99');
  assert.equal(ok('a = 2024-01-01junk\n').a, '2024-01-01junk');
});

test('TOML known gap: control characters in a string or comment read through (#1563: refused)', () => {
  assert.equal(ok('a = "x\u0000y"\n').a, 'x\u0000y');
  assert.equal(ok('a = "x\u0001y"\n').a, 'x\u0001y');
  assert.deepEqual(plain(ok('a = 1 # \u0001\n')), { a: 1 });
});

test('TOML known gap: an undefined escape is accepted, the single-line form drops the backslash (#1563: refused)', () => {
  assert.equal(ok('a = "x\\qy"\n').a, 'xqy');
  assert.equal(ok('a = "x\\ey"\n').a, 'xey');
  assert.equal(ok('a = "x\\x41y"\n').a, 'xx41y');
  assert.equal(ok('a = """x\\qy"""\n').a, 'x\\qy', 'the multi-line form keeps the backslash');
});

/* ------------------------------ JSONC: shapes read correctly ------------------------------ */

test('JSONC: CRLF line endings, comments between tokens and a BOM', () => {
  assert.deepEqual(parseJsonc('{\r\n// c\r\n"a":1, /* b\r\n */ "b": [1,\r\n2,],\r\n}\r\n'), { a: 1, b: [1, 2] });
  assert.deepEqual(parseJsonc('\ufeff{"a":1}'), { a: 1 });
  assert.throws(() => parseJsonc('\ufeff\ufeff{"a":1}'), Error);
});

test('JSONC: error lines count the lines of the original text, comments included', () => {
  assert.throws(() => parseJsonc('{\n// one\n/* two\nthree */\n"a" 1}'), (e) => e.line === 5);
  assert.throws(() => parseJsonc('{\n\n"a" 1}'), (e) => e.line === 3);
});

test('JSONC: comment-like text inside strings is text, an escaped quote does not end the string', () => {
  assert.deepEqual(parseJsonc('{"a":"http://x.invalid/a" /* c */, "b":"\\" // not a comment", "c":["a,"]}'), { a: 'http://x.invalid/a', b: '" // not a comment', c: ['a,'] });
});

test('JSONC: JSON that is not JSON is refused', () => {
  for (const src of ['', '   ', '// only a comment', '{"a":1}{"b":2}', '{"a":1} x', '[1,,]', '[,1]', "{'a':1}", '{a:1}', '{"a":NaN}', '{"a":0x10}', '{"a":+1}',
    '{"a":01}', '{"a":"x\ty"}', '{"a":"x', '{"a":"x\\', '{"a":1', '{"a":\u00a01}']) {
    assert.throws(() => parseJsonc(src), (e) => e instanceof Error, JSON.stringify(src));
  }
});

test('JSONC: a duplicate key keeps the last value, like JSON.parse and the agents', () => {
  assert.deepEqual(parseJsonc('{"a":1,"a":2}'), { a: 2 });
});

test('JSONC: a very deep array is read or refused as an Error, never another failure', () => {
  // How deep the engine goes depends on the Node build, so both outcomes are fine.
  try {
    parseJsonc('['.repeat(100000) + ']'.repeat(100000));
  } catch (e) {
    assert.ok(e instanceof Error);
  }
});

test('JSONC: a __proto__ key is an own property, not the prototype', () => {
  const v = parseJsonc('{"__proto__":{"polluted":true}}');
  assert.equal(Object.prototype.hasOwnProperty.call(v, '__proto__'), true);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
});

/* ------------------------------ JSONC: known gaps (current behaviour pinned) ------------------------------
   Same rule as the TOML gaps: PR #1563 changes all of these; flip them when it merges. */

test('JSONC known gap: an engine message without a position gives line 1 (#1563: the real line, 3)', () => {
  assert.throws(() => parseJsonc('{\n"a":1,\n"b":NaN}'), (e) => e.line === 1);
  assert.throws(() => parseJsonc('{\n"a":1,\n"b":x}'), (e) => e.line === 1);
});

test('JSONC known gap: {,} and [,] read as empty and an unterminated block comment is ignored (#1563: refused)', () => {
  assert.deepEqual(parseJsonc('{,}'), {});
  assert.deepEqual(parseJsonc('[,]'), []);
  assert.deepEqual(parseJsonc('{"a":1} /* x'), { a: 1 });
});
