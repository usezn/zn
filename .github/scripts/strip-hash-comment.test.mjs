// Tests of strip-hash-comment.mjs. Run: node --test .github/scripts/strip-hash-comment.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { stripHashComment, stripYamlComment, stripYamlLineComment } from './strip-hash-comment.mjs';

test('a trailing comment after whitespace is stripped', () => {
  assert.equal(stripHashComment('zn status # show the state'), 'zn status');
  assert.equal(stripHashComment('zn status   #no space needed after it'), 'zn status');
  assert.equal(stripHashComment('# whole line comment'), '');
});

test('a hash inside double quotes is text, so the rest of the line is kept', () => {
  const line = 'zn secret set "a # b" && zn bogus';
  assert.equal(stripHashComment(line), line);
  assert.equal(stripHashComment('echo "#" # real comment'), 'echo "#"');
});

test('a hash inside single quotes is text', () => {
  const line = "echo 'x #' ; zn bogus";
  assert.equal(stripHashComment(line), line);
  assert.equal(stripHashComment("echo 'say \"hi\" #x' # real"), "echo 'say \"hi\" #x'");
});

test('an escaped hash is text, outside and inside double quotes', () => {
  assert.equal(stripHashComment('zn status \\# not a comment'), 'zn status \\# not a comment');
  assert.equal(stripHashComment('echo "a \\" # b" # c'), 'echo "a \\" # b"');
});

test('a hash inside a word is text', () => {
  assert.equal(stripHashComment('zn status a#b'), 'zn status a#b');
  assert.equal(stripHashComment('echo $# args'), 'echo $# args');
  assert.equal(stripHashComment('echo ${#list}'), 'echo ${#list}');
});

test('a quote that starts inside the comment does not change where the comment starts', () => {
  assert.equal(stripHashComment('zn x # "unclosed'), 'zn x');
});

test('shell rule on a shell line with a quoted hash', () => {
  assert.equal(stripHashComment("    if: contains(a, ' #') # note"), "    if: contains(a, ' #')");
});

test('a line without a comment is returned unchanged', () => {
  assert.equal(stripHashComment('zn status'), 'zn status');
  assert.equal(stripHashComment(''), '');
});

test('yaml: a quote inside a plain scalar is text, the comment starts at the first " #"', () => {
  assert.equal(stripYamlComment(' deploy "x #y" # note'), 'deploy "x');
  assert.equal(stripYamlComment(" Don't deploy # note"), "Don't deploy");
  assert.equal(stripYamlComment(' a#b'), 'a#b');
});

test('yaml: a quoted scalar ends at its closing quote and keeps a hash inside it', () => {
  assert.equal(stripYamlComment(' "a #b" # note'), '"a #b"');
  assert.equal(stripYamlComment(" 'it''s #1' # note"), "'it''s #1'");
  assert.equal(stripYamlComment(' "a \\" #b" # note'), '"a \\" #b"');
  assert.equal(stripYamlComment(' "x" # "y"'), '"x"');
  assert.equal(stripYamlComment(' "x"#y'), '"x"#y');
});

test('yaml: a value with no comment, and an empty value, are unchanged', () => {
  assert.equal(stripYamlComment(' plain value  '), 'plain value');
  assert.equal(stripYamlComment(''), '');
  assert.equal(stripYamlComment(' # only a comment'), '');
});

test('yaml: a mapping line keeps its key and applies the yaml rule to the value', () => {
  assert.equal(stripYamlLineComment('      contents: read # why'), '      contents: read');
  assert.equal(stripYamlLineComment('      "contents": read # why'), '      "contents": read');
  assert.equal(stripYamlLineComment("      'contents': 'read' # why"), "      'contents': 'read'");
  assert.equal(stripYamlLineComment('      contents: read'), '      contents: read');
});

test('yaml: a non-mapping line and a list item keep their indentation', () => {
  assert.equal(stripYamlLineComment('      - run # x'), '      - run');
  assert.equal(stripYamlLineComment('      - run'), '      - run');
  assert.equal(stripYamlLineComment('      - "a #b" # x'), '      - "a #b"');
  assert.equal(stripYamlLineComment('      - key: "v #1" # x'), '      - key: "v #1"');
  assert.equal(stripYamlLineComment("      - Don't stop # x"), "      - Don't stop");
  assert.equal(stripYamlLineComment('      plain text # x'), '      plain text');
  assert.equal(stripYamlLineComment('      plain text'), '      plain text');
  assert.equal(stripYamlLineComment('      # only a comment'), '');
});
