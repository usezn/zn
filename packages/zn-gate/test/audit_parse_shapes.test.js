'use strict';
// Shapes of config text that lib/audit/parse.js (the JSONC and TOML readers behind
// `zn audit` and the Codex checks) reads or refuses. Cases marked with `skip` document
// a known gap; each skip reason names the finding in the audit notes, so the case
// can be switched on when the reader is fixed. Fictitious values only.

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

test('TOML: arrays, inline tables and keys the Codex files use', () => {
  const d = plain(ok([
    'true = 1', '1234 = 2', '"" = 3', 'a . b = 4', '[ x . y ]', 'k = [1, "s", true,]', 'i = {p = 1, "q.r" = 2}',
    '[hooks.state."/home/user/.codex/hooks.json:pre_tool_use:0:0"]', 'enabled = false',
    '[[arr]]', 'n = 1', '[arr.sub]', 'm = 2', '[[arr]]', 'n = 3',
  ].join('\n')));
  assert.equal(d.true, 1);
  assert.equal(d['1234'], 2);
  assert.equal(d[''], 3);
  assert.equal(d.a.b, 4);
  assert.deepEqual(d.x.y.k, [1, 's', true]);
  assert.equal(d.x.y.i['q.r'], 2);
  assert.equal(d.hooks.state['/home/user/.codex/hooks.json:pre_tool_use:0:0'].enabled, false);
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

/* ------------------------------ TOML: known gaps (skipped) ------------------------------ */

test('TOML: \\u, \\U, \\r, \\b and \\f escapes in a multi-line basic string are decoded', { skip: 'finding F1: multiline() only decodes \\", \\\\, \\n, \\t' }, () => {
  assert.equal(ok('a = """x\\u0041y"""\n').a, 'xAy');
  assert.equal(ok('a = """x\\U00000041y"""\n').a, 'xAy');
  assert.equal(ok('a = """x\\ry"""\n').a, 'x\ry');
  assert.equal(ok('a = """x\\by"""\n').a, 'x\by');
  assert.equal(ok('a = """x\\fy"""\n').a, 'x\fy');
});

test('TOML: the single-line and multi-line basic strings agree on a value', { skip: 'finding F1: "\\u0041" gives A, """\\u0041""" gives the six characters' }, () => {
  assert.equal(ok('a = "\\u0041"\nb = """\\u0041"""\n').a, ok('a = "\\u0041"\nb = """\\u0041"""\n').b);
});

test('TOML: a line-ending backslash may be followed by spaces before the newline', { skip: 'finding F9: only a backslash directly before the newline is a continuation' }, () => {
  assert.equal(ok('a = """x\\ \n   y"""\n').a, 'xy');
});

test('TOML: an escaped quote before the closing run of quotes does not end the string early', { skip: 'finding F2: indexOf finds the escaped quote as the start of the delimiter' }, () => {
  assert.equal(ok('a = """a\\""" b"""\n').a, 'a""" b');
});

test('TOML: a backslash-newline is refused in a single-line basic string', { skip: 'finding F3: accepted, and the line counter does not advance' }, () => {
  refused('a = "x\\\ny"\n');
});

test('TOML: the line of an error after a backslash-newline inside a basic string is right', { skip: 'finding F3: reports line 3, the error is on line 4' }, () => {
  assert.throws(() => parseToml('a = "x\\\ny"\nb = 1\nc = bad bad\n'), (e) => e.line === 4);
});

test('TOML: a duplicate key is refused', { skip: 'finding F5: the last value wins silently' }, () => {
  refused('a = 1\na = 2\n');
  refused('a.b = 1\na.b = 2\n');
  refused('a = 1\n"a" = 2\n');
  refused('a = {x = 1, x = 2}\n');
});

test('TOML: a table defined twice, or over a value, is refused', { skip: 'finding F5: tables merge, a scalar is replaced by a table' }, () => {
  refused('[a]\nx = 1\n[a]\ny = 2\n');
  refused('a = 1\n[a]\nx = 1\n');
  refused('a = 1\na.b = 2\n');
  refused('a.b = 1\n[a]\nc = 2\n');
});

test('TOML: an inline table and a static array cannot be extended later', { skip: 'finding F5: both are extended' }, () => {
  refused('a = {x = 1}\n[a]\ny = 2\n');
  refused('a = [1]\n[[a]]\nx = 1\n');
  refused('[a.b]\ny = 1\n[[a]]\nx = 2\n');
});

test('TOML: integers and floats follow the format', { skip: 'finding F5: leading zeros, stray underscores and bare dots read as numbers' }, () => {
  for (const src of ['a = 012\n', 'a = 1__0\n', 'a = 1_\n', 'a = 0x_f\n', 'a = 1.\n', 'a = .5\n']) refused(src);
});

test('TOML: integers beyond 64 bits are refused or kept exact', { skip: 'finding F5: 9223372036854775808 becomes 9223372036854776000' }, () => {
  const v = ok('a = 9223372036854775808\n').a;
  assert.ok(typeof v === 'bigint' || String(v) === '9223372036854775808');
});

test('TOML: a date that is not a date, or has trailing text, is refused', { skip: 'finding F5: only the leading digits are checked' }, () => {
  refused('a = 9999-99-99\n');
  refused('a = 2024-01-01junk\n');
});

test('TOML: control characters in a string are refused', { skip: 'finding F5: NUL and U+0001 read through' }, () => {
  refused('a = "x\u0000y"\n');
  refused('a = "x\u0001y"\n');
  refused('a = 1 # \u0001\n');
});

test('TOML: an escape the format does not define is refused', { skip: 'finding F5: "\\q" reads as "q", "\\e" as "e", "\\x41" as "x41"; the multi-line form keeps the backslash instead' }, () => {
  refused('a = "x\\qy"\n');
  refused('a = """x\\qy"""\n');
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

/* ------------------------------ JSONC: known gaps (skipped) ------------------------------ */

test('JSONC: the line of an error is right when the engine message has no position', { skip: 'finding F4: "Unexpected token" messages carry no position, the line falls back to 1' }, () => {
  assert.throws(() => parseJsonc('{\n"a":1,\n"b":NaN}'), (e) => e.line === 3);
  assert.throws(() => parseJsonc('{\n"a":1,\n"b":x}'), (e) => e.line === 3);
});

test('JSONC: a comma with nothing around it, and an unterminated block comment, are refused', { skip: 'finding F6: {,} and [,] read as empty, a block comment may run to the end of the file' }, () => {
  assert.throws(() => parseJsonc('{,}'), Error);
  assert.throws(() => parseJsonc('[,]'), Error);
  assert.throws(() => parseJsonc('{"a":1} /* x'), Error);
});
