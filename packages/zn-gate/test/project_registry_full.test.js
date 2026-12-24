'use strict';

// lib/project-registry.js tryAdd at the entry limit: a new folder is refused with reason 'full' and the list is left
// as it was, while a folder that is already listed is still accepted. Fake folders under a temporary root only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('../lib/project-registry');
const { tempDir } = require('./helpers/tmp');

function setup(t) {
  const home = tempDir(t, 'zn-preg-home-');
  const root = tempDir(t, 'zn-preg-root-');
  const opts = { home, env: { HOME: home, USERPROFILE: home } };
  return { root, opts };
}

// Writes a list that already holds MAX_ENTRIES folders, all under `root`, and checks it stays under MAX_BYTES so the
// list is read as full rather than as too large.
function seedFull(root, opts) {
  const projects = [];
  for (let i = 0; i < registry.MAX_ENTRIES; i++) projects.push({ dir: path.join(root, 'p' + i), agent: 'codex' });
  const file = registry.registryFile(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify({ version: 1, projects });
  fs.writeFileSync(file, text);
  assert.ok(Buffer.byteLength(text) < registry.MAX_BYTES, 'the seeded list is under the size limit');
  assert.equal(registry.list(opts).length, registry.MAX_ENTRIES);
  return { file, projects, text };
}

test('tryAdd refuses a new folder with reason full when the list holds MAX_ENTRIES folders', (t) => {
  const { root, opts } = setup(t);
  const { file, projects, text } = seedFull(root, opts);
  const fresh = path.join(root, 'new-project');
  assert.deepEqual(registry.tryAdd(fresh, 'codex', opts), { ok: false, reason: 'full' });
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the list file is not rewritten');
  assert.deepEqual(registry.list(opts), projects, 'no entry was evicted');
});

test('tryAdd still returns ok for a folder that is already listed when the list is full', (t) => {
  const { root, opts } = setup(t);
  const { file, projects, text } = seedFull(root, opts);
  for (const p of [projects[0], projects[projects.length - 1]]) {
    assert.deepEqual(registry.tryAdd(p.dir, p.agent, opts), { ok: true, reason: null });
  }
  assert.deepEqual(registry.tryAdd(path.join(root, 'p7', '.'), 'codex', opts), { ok: true, reason: null },
    'the same folder written another way is matched');
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the list file is not rewritten');
  assert.deepEqual(registry.list(opts), projects);
});

test('tryAdd refuses a listed folder with a new agent when the list is full', (t) => {
  const { root, opts } = setup(t);
  const { projects } = seedFull(root, opts);
  assert.deepEqual(registry.tryAdd(projects[0].dir, 'claude-code', opts), { ok: false, reason: 'full' });
  assert.deepEqual(registry.list(opts), projects);
});
