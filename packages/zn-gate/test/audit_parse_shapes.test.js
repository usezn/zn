'use strict';
// Shapes of config text that lib/audit/parse.js (the JSONC and TOML readers behind
// `zn-gate audit` and the editor config checks) reads or refuses, checked against the format rules.
// Fictitious values only.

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

/* ------------------------------ TOML: strings, keys, tables, numbers, dates ------------------------------
   Cases marked SECURITY close a real risk: a later line must never silently change an earlier setting (for
   example a hook flag), which is what an audit must not miss. */

test('TOML: \\u, \\U, \\r, \\b and \\f are decoded in a multi-line basic string', () => {
  assert.equal(ok('a = """x\\u0041y"""\n').a, 'xAy');
  assert.equal(ok('a = """x\\U00000041y"""\n').a, 'xAy');
  assert.equal(ok('a = """x\\ry"""\n').a, 'x\ry');
  assert.equal(ok('a = """x\\by"""\n').a, 'x\by');
  assert.equal(ok('a = """x\\fy"""\n').a, 'x\fy');
});

test('TOML: single-line and multi-line basic strings decode \\u0041 the same way', () => {
  const d = ok('a = "\\u0041"\nb = """\\u0041"""\n');
  assert.equal(d.a, 'A');
  assert.equal(d.b, 'A');
});

test('TOML: a line-ending backslash followed by spaces is a line continuation', () => {
  assert.equal(ok('a = """x\\ \n   y"""\n').a, 'xy');
});

test('TOML: an escaped quote before the closing quotes stays inside the multi-line string', () => {
  assert.equal(ok('a = """a\\""" b"""\n').a, 'a""" b');
});

test('TOML: a backslash-newline in a single-line basic string is refused', () => {
  assert.throws(() => parseToml('a = "x\\\ny"\n'), (e) => e instanceof Error && e.line === 1);
});

test('TOML: the refusal of a backslash-newline in a basic string reports line 1, not a later line', () => {
  assert.throws(() => parseToml('a = "x\\\ny"\nb = 1\nc = bad bad\n'), (e) => e.line === 1);
});

test('TOML (SECURITY, duplicate key): a duplicate key is refused instead of the last value winning', () => {
  const dup = (src, line) => assert.throws(() => parseToml(src), (e) => e instanceof Error && /duplicate key/.test(e.message) && e.line === line);
  dup('a = 1\na = 2\n', 2);
  dup('a.b = 1\na.b = 2\n', 2);
  dup('a = 1\n"a" = 2\n', 2);
  dup('a = {x = 1, x = 2}\n', 1);
  // The risk it closes: a later line turning an earlier setting back on without any error.
  dup('[hooks.state."/example/hooks.json:pre_tool_use:0:0"]\nenabled = false\nenabled = true\n', 3);
});

test('TOML (SECURITY, table redefined): a table defined twice, or over a value, is refused', () => {
  const dup = (src, line) => assert.throws(() => parseToml(src), (e) => e instanceof Error && /already defined/.test(e.message) && e.line === line);
  dup('[a]\nx = 1\n[a]\ny = 2\n', 3);
  dup('a = 1\n[a]\nx = 1\n', 2);
  dup('a = 1\na.b = 2\n', 2);
  dup('a.b = 1\n[a]\nc = 2\n', 2);
  // The risk it closes: a second [h] header overriding the first one's flag with no error.
  dup('[h]\nenabled = false\n[h]\nenabled = true\n', 3);
});

test('TOML: an inline table and a static array cannot be extended later', () => {
  assert.throws(() => parseToml('a = {x = 1}\n[a]\ny = 2\n'), (e) => /already defined/.test(e.message) && e.line === 2);
  assert.throws(() => parseToml('a = [1]\n[[a]]\nx = 1\n'), (e) => /not an array of tables/.test(e.message) && e.line === 2);
  assert.throws(() => parseToml('[a.b]\ny = 1\n[[a]]\nx = 2\n'), (e) => /not an array of tables/.test(e.message) && e.line === 3);
});

test('TOML: leading zeros, stray underscores and bare dots are not numbers', () => {
  for (const v of ['012', '1__0', '1_', '0x_f', '1.', '.5']) {
    assert.throws(() => parseToml('a = ' + v + '\n'), (e) => /invalid value/.test(e.message) && e.line === 1, v);
  }
});

test('TOML: an integer beyond 64 bits is refused', () => {
  assert.throws(() => parseToml('a = 9223372036854775808\n'), (e) => /64 bits/.test(e.message) && e.line === 1);
});

test('TOML: a date that is not a date, or has trailing text, is refused', () => {
  assert.throws(() => parseToml('a = 9999-99-99\n'), (e) => /invalid date/.test(e.message) && e.line === 1);
  assert.throws(() => parseToml('a = 2024-01-01junk\n'), (e) => /invalid date/.test(e.message) && e.line === 1);
});

test('TOML: control characters in a string or a comment are refused', () => {
  assert.throws(() => parseToml('a = "x\u0000y"\n'), (e) => /control character in string/.test(e.message) && e.line === 1);
  assert.throws(() => parseToml('a = "x\u0001y"\n'), (e) => /control character in string/.test(e.message) && e.line === 1);
  assert.throws(() => parseToml('a = 1 # \u0001\n'), (e) => /control character in comment/.test(e.message) && e.line === 1);
});

test('TOML: an undefined escape is refused in both string forms', () => {
  for (const src of ['a = "x\\qy"\n', 'a = "x\\ey"\n', 'a = "x\\x41y"\n', 'a = """x\\qy"""\n']) {
    assert.throws(() => parseToml(src), (e) => /invalid escape/.test(e.message) && e.line === 1, JSON.stringify(src));
  }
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

/* ------------------------------ JSONC: error positions and malformed shapes ------------------------------ */

test('JSONC: an engine message without a position still reports the real line', () => {
  assert.throws(() => parseJsonc('{\n"a":1,\n"b":NaN}'), (e) => e.line === 3);
  assert.throws(() => parseJsonc('{\n"a":1,\n"b":x}'), (e) => e.line === 3);
});

test('JSONC: {,} and [,] are refused, and so is an unterminated block comment', () => {
  assert.throws(() => parseJsonc('{,}'), (e) => e instanceof Error && e.line === 1);
  assert.throws(() => parseJsonc('[,]'), (e) => e instanceof Error && e.line === 1);
  assert.throws(() => parseJsonc('{"a":1} /* x'), (e) => /Unterminated/.test(e.message) && e.line === 1);
});
