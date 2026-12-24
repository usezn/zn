'use strict';

// The list of projects (lib/project-registry.js) reports why a file it cannot use was refused: a damaged JSON file,
// JSON without a projects list and a file over the size limit each give their own error text and no entries.
// Every file is written into a temporary ZN_HOME folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const registry = require('../lib/project-registry');
const { tempDir } = require('./helpers/tmp');

// load() is not exported: compile a private copy of the module that also exports it.
function loadFunction() {
  const file = require.resolve('../lib/project-registry');
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(fs.readFileSync(file, 'utf8') + '\nmodule.exports.load = load;\n', file);
  return m.exports.load;
}
const load = loadFunction();

function homeWith(t, content) {
  const home = tempDir(t, 'zn-registry-load-');
  const env = { ZN_HOME: home };
  fs.writeFileSync(registry.registryFile({ env }), content);
  return env;
}

test('a damaged JSON file reports that the file is damaged', (t) => {
  const env = homeWith(t, '{"version": 1, "projects": [');
  assert.deepEqual(load({ env }), { entries: [], error: 'file is damaged' });
  assert.deepEqual(registry.list({ env }), []);
});

test('JSON without a projects list reports unexpected content', (t) => {
  for (const content of ['{"version": 1}', '{"version": 1, "projects": {}}', 'null', '[]']) {
    const env = homeWith(t, content);
    assert.deepEqual(load({ env }), { entries: [], error: 'unexpected content' }, content);
    assert.deepEqual(registry.list({ env }), [], content);
  }
});

test('a file over the size limit reports that the file is too large', (t) => {
  // Valid JSON, so only the size can be the reason it is refused.
  const head = '{"version": 1, "projects": []';
  const content = head + ' '.repeat(registry.MAX_BYTES - head.length) + '}';
  assert.equal(Buffer.byteLength(content), registry.MAX_BYTES + 1);
  const env = homeWith(t, content);
  assert.deepEqual(load({ env }), { entries: [], error: 'file is too large' });
  assert.deepEqual(registry.list({ env }), []);
});

test('a file exactly at the size limit is still read', (t) => {
  const head = '{"version": 1, "projects": []';
  const content = head + ' '.repeat(registry.MAX_BYTES - head.length - 1) + '}';
  assert.equal(Buffer.byteLength(content), registry.MAX_BYTES);
  const env = homeWith(t, content);
  assert.deepEqual(load({ env }), { entries: [], error: null });
});
