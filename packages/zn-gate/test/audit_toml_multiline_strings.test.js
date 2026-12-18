'use strict';
// TOML strings in the config readers behind `zn audit`: the escapes of single-line and multi-line basic strings,
// and the quotes next to the closing delimiter of a multi-line string. Fictitious values only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseToml } = require('../lib/audit/parse');

const ok = (src) => parseToml(src).data;
const refused = (src) => assert.throws(() => parseToml(src), (e) => e instanceof Error && typeof e.line === 'number', src);

test('TOML: multi-line basic strings decode \\u, \\U, \\r, \\b and \\f', () => {
  assert.equal(ok('a = """x\\u0041y"""\n').a, 'xAy');
  assert.equal(ok('a = """x\\U00000041y"""\n').a, 'xAy');
  assert.equal(ok('a = """x\\ry"""\n').a, 'x\ry');
  assert.equal(ok('a = """x\\by"""\n').a, 'x\by');
  assert.equal(ok('a = """x\\fy"""\n').a, 'x\fy');
  assert.equal(ok('a = """x\\ty\\nz\\"q\\\\"""\n').a, 'x\ty\nz"q\\');
});

test('TOML: an escaped command word reads the same in both string forms', () => {
  const d = ok('one = "\\u0063url https://example.invalid/x"\nmany = """\\u0063url https://example.invalid/x"""\n');
  assert.equal(d.one, 'curl https://example.invalid/x');
  assert.equal(d.many, d.one);
});

test('TOML: an escape the format does not define is refused in both string forms', () => {
  for (const src of ['a = "x\\qy"\n', 'a = """x\\qy"""\n', 'a = "\\e"\n', 'a = """\\x41"""\n', 'a = "x\\\ny"\n', 'a = "x\\']) refused(src);
});

test('TOML: a unicode escape that is not a scalar value is refused', () => {
  for (const src of ['a = "\\uD800"\n', 'a = """\\uDFFF"""\n', 'a = "\\U00110000"\n', 'a = """\\U00110000"""\n', 'a = """\\u00zz"""\n', 'a = """\\u00"""\n']) refused(src);
});

test('TOML: the line of an error is right after an escape in a multi-line string', () => {
  assert.throws(() => parseToml('a = """x\\u0041\ny"""\nb = bad bad\n'), (e) => e.line === 3);
  assert.throws(() => parseToml('a = "x\\u0041"\nb = 1\nc = bad bad\n'), (e) => e.line === 3);
});

test('TOML: a line-ending backslash drops the break and the white space, with spaces before the break, and with CRLF', () => {
  assert.equal(ok('a = """x\\\n   y"""\n').a, 'xy');
  assert.equal(ok('a = """x\\ \t\n\n   y"""\n').a, 'xy');
  assert.equal(ok('a = """x\\\r\n   y"""\r\n').a, 'xy');
  assert.equal(ok('a = """x \\\n   y"""\n').a, 'x y');
  assert.throws(() => parseToml('a = """x\\\n\n   y"""\nb = bad bad\n'), (e) => e.line === 4);
});

test('TOML: an escaped quote before the closing quotes does not end the string early', () => {
  assert.equal(ok('a = """a\\""" b"""\n').a, 'a""" b');
  assert.equal(ok('a = """x\\""""\n').a, 'x"');
  assert.equal(ok('a = """x\\"\\"\\""""\n').a, 'x"""');
  assert.equal(ok('a = """x\\\\"""\n').a, 'x\\');
  assert.equal(ok('a = """x\\\\\\""""\n').a, 'x\\"');
});

test('TOML: one or two quotes may sit right before the closing delimiter, more are refused', () => {
  assert.equal(ok('a = """x""""\n').a, 'x"');
  assert.equal(ok('a = """x"""""\n').a, 'x""');
  assert.equal(ok('a = """x"" y" z"""\n').a, 'x"" y" z');
  refused('a = """x""""""\n');
  assert.equal(ok("a = '''x''''\n").a, "x'");
  assert.equal(ok("a = '''x'''''\n").a, "x''");
  assert.equal(ok("a = '''x'' y' z'''\n").a, "x'' y' z");
  refused("a = '''x''''''\n");
  refused('a = """x""\n');
  refused('a = """x\\"""\n');
});

test('TOML: backslashes in a multi-line literal string stay as they are', () => {
  assert.equal(ok("a = '''C:\\new\\u0041'''\n").a, 'C:\\new\\u0041');
});

test('TOML: a multi-line string right after the opening quotes may start with a newline, CRLF included', () => {
  assert.equal(ok('a = """\nx"""\n').a, 'x');
  assert.equal(ok('a = """\r\nx"""\r\n').a, 'x');
  assert.equal(ok('a = """\n\nx"""\n').a, '\nx');
});
