'use strict';

// patchTextOf and patchInput of the Copilot adapter: a patch that names one
// file, a patch that names several files, and an empty value.

const test = require('node:test');
const assert = require('node:assert/strict');
const { patchTextOf, patchInput } = require('../lib/agents/copilot');

const wrap = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');

const ONE_FILE = wrap('*** Add File: src/example.js', '+const a = 1;');
const SEVERAL_FILES = wrap(
  '*** Add File: src/a.js',
  '+const a = 1;',
  '*** Update File: src/b.js',
  '@@',
  '-const b = 1;',
  '+const b = 2;',
  '*** Delete File: src/c.js',
  '*** Update File: src/d.js',
  '*** Move to: src/e.js',
);

test('patchTextOf: apply_patch with one file returns the patch text', () => {
  assert.equal(patchTextOf('apply_patch', { input: ONE_FILE }), ONE_FILE);
});

test('patchTextOf: apply_patch with several files returns the whole patch text', () => {
  assert.equal(patchTextOf('apply_patch', { input: SEVERAL_FILES }), SEVERAL_FILES);
});

test('patchTextOf: another tool whose argument starts a patch returns that argument', () => {
  assert.equal(patchTextOf('edit', { other: 'x', body: SEVERAL_FILES }), SEVERAL_FILES);
});

test('patchTextOf: apply_patch with an empty or missing value returns an empty string', () => {
  assert.equal(patchTextOf('apply_patch', { input: '' }), '');
  assert.equal(patchTextOf('apply_patch', {}), '');
});

test('patchTextOf: apply_patch skips an empty key and takes the next non-empty one', () => {
  assert.equal(patchTextOf('apply_patch', { input: '', patch: ONE_FILE }), ONE_FILE);
});

test('patchTextOf: another tool with an empty value is not a patch', () => {
  assert.equal(patchTextOf('edit', { input: '' }), undefined);
  assert.equal(patchTextOf('edit', {}), undefined);
});

test('patchInput: one file gives that file as path and paths', () => {
  assert.deepEqual(patchInput(ONE_FILE), {
    path: 'src/example.js',
    paths: ['src/example.js'],
    alsoReadCheck: true,
    tooLong: false,
    unparsed: false,
    texts: [{ key: ['input'], value: ONE_FILE }],
  });
});

test('patchInput: several files are all listed in patch order, the first is path', () => {
  const input = patchInput(SEVERAL_FILES);
  assert.equal(input.path, 'src/a.js');
  assert.deepEqual(input.paths, ['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js', 'src/e.js']);
  assert.equal(input.alsoReadCheck, true);
  assert.equal(input.tooLong, false);
  assert.equal(input.unparsed, false);
  assert.deepEqual(input.texts, [{ key: ['input'], value: SEVERAL_FILES }]);
});

test('patchInput: an empty value names no file and is marked unparsed', () => {
  assert.deepEqual(patchInput(''), {
    path: undefined,
    paths: [],
    alsoReadCheck: true,
    tooLong: false,
    unparsed: true,
    texts: [{ key: ['input'], value: '' }],
  });
});

test('patchInput: a patch with no file lines is marked unparsed', () => {
  const empty = wrap();
  const input = patchInput(empty);
  assert.deepEqual(input.paths, []);
  assert.equal(input.path, undefined);
  assert.equal(input.unparsed, true);
});

test('patchTextOf then patchInput: an empty apply_patch call is marked unparsed', () => {
  const input = patchInput(patchTextOf('apply_patch', { input: '' }));
  assert.deepEqual(input.paths, []);
  assert.equal(input.unparsed, true);
});
