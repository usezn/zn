'use strict';
// The texts a file-writing call carries are read for every agent; anything that may have gone unread sets `bad`, which the
// adapters turn into a refusal (fail closed).

const test = require('node:test');
const assert = require('node:assert/strict');
const { writeTexts } = require('../lib/agents/write-texts');
const { MAX_NEST_DEPTH } = require('../lib/nest-limits');

const KEYS = ['content', 'old_string', 'new_string'];

test('writeTexts: arguments that are not a plain object give no texts and are not bad', () => {
  for (const v of [null, undefined, 'text', 42, true, ['content']]) {
    const r = writeTexts(v, KEYS);
    assert.deepEqual([...r], []);
    assert.notEqual(r.bad, true);
  }
});

test('writeTexts: top-level named strings are returned with their key path', () => {
  const r = writeTexts({ file_path: '/example/a.txt', content: 'body', other: 'ignored' }, KEYS);
  assert.deepEqual([...r], [{ key: ['content'], value: 'body' }]);
  assert.notEqual(r.bad, true);
});

test('writeTexts: null and undefined values for a named key are skipped, not bad', () => {
  const r = writeTexts({ content: null, old_string: undefined, new_string: 'x' }, KEYS);
  assert.deepEqual([...r], [{ key: ['new_string'], value: 'x' }]);
  assert.notEqual(r.bad, true);
});

test('writeTexts: a named key that is not a string fails closed', () => {
  for (const v of [42, true, { a: 1 }, ['x']]) {
    assert.equal(writeTexts({ content: v }, KEYS).bad, true, JSON.stringify(v));
  }
});

test('writeTexts: edit lists are walked, one entry per change, with the index in the key', () => {
  const r = writeTexts({ edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }, KEYS);
  assert.deepEqual([...r].map((x) => x.key.join('.') + '=' + x.value), [
    'edits.0.old_string=a', 'edits.0.new_string=b', 'edits.1.old_string=c', 'edits.1.new_string=d',
  ]);
  assert.notEqual(r.bad, true);
});

test('writeTexts: an entry of a change list that is not an object fails closed, for every list name', () => {
  for (const name of ['edits', 'ReplacementChunks', 'replacementChunks', 'replacement_chunks', 'changes', 'chunks']) {
    for (const entry of ['plain text', 7, null, ['nested']]) {
      const r = writeTexts({ [name]: [{ new_string: 'ok' }, entry] }, KEYS);
      assert.equal(r.bad, true, name + ' ' + JSON.stringify(entry));
    }
  }
});

test('writeTexts: a list that is not a change list may hold non-objects without being bad', () => {
  const r = writeTexts({ args: ['one', 2, null, { content: 'in list' }] }, KEYS);
  assert.deepEqual([...r], [{ key: ['args', 3, 'content'], value: 'in list' }]);
  assert.notEqual(r.bad, true);
});

test('writeTexts: nesting up to the limit is read, one level deeper is bad', () => {
  const nest = (levels) => {
    let v = { content: 'deep' };
    for (let i = 0; i < levels; i++) v = { wrap: v };
    return v;
  };
  const ok = writeTexts(nest(MAX_NEST_DEPTH), KEYS);
  assert.equal(ok.length, 1);
  assert.notEqual(ok.bad, true);
  const over = writeTexts(nest(MAX_NEST_DEPTH + 1), KEYS);
  assert.equal(over.bad, true);
  assert.equal(over.length, 0, 'the text below the limit is not returned, so the call must be refused');
});

test('writeTexts: a list is not a level, so a long list of changes does not use up the depth', () => {
  let v = { content: 'deep' };
  for (let i = 0; i < MAX_NEST_DEPTH; i++) v = { edits: [v] };
  const r = writeTexts(v, KEYS);
  assert.equal(r.length, 1);
  assert.notEqual(r.bad, true);
});

test('writeTexts: a shared or cyclic object is visited once and does not loop', () => {
  const a = { content: 'x' };
  const cyc = { a, again: a };
  cyc.self = cyc;
  const r = writeTexts(cyc, KEYS);
  assert.deepEqual([...r], [{ key: ['a', 'content'], value: 'x' }]);
});

test('writeTexts: only the listed keys are read', () => {
  const r = writeTexts({ content: 'x', new_string: 'y' }, ['new_string']);
  assert.deepEqual([...r], [{ key: ['new_string'], value: 'y' }]);
});
