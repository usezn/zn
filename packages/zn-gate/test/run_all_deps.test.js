'use strict';
// run-all.js names the packages that npm ci installs and a checkout may lack, once, before any step.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { missingDependencies } = require('./run-all');

function project(t, deps, installed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-runall-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: deps.runtime || {}, devDependencies: deps.dev || {} }));
  for (const name of installed) {
    const d = path.join(dir, 'node_modules', name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(d, 'index.js'), 'module.exports = {};\n');
  }
  return dir;
}

test('run-all: a checkout without node_modules names every package it needs', (t) => {
  const dir = project(t, { runtime: { 'fake-runtime-pkg': '1.0.0' }, dev: { 'fake-dev-pkg': '1.0.0' } }, []);
  assert.deepEqual(missingDependencies(dir).sort(), ['fake-dev-pkg', 'fake-runtime-pkg']);
});

test('run-all: installed packages are not reported', (t) => {
  const dir = project(t, { runtime: { 'fake-runtime-pkg': '1.0.0' }, dev: { 'fake-dev-pkg': '1.0.0' } }, ['fake-runtime-pkg']);
  assert.deepEqual(missingDependencies(dir), ['fake-dev-pkg']);
  assert.deepEqual(missingDependencies(project(t, { runtime: { a: '1' } }, ['a'])), []);
});
