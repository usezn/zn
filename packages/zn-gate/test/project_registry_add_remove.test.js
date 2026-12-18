'use strict';
// add, remove and list in lib/project-registry.js, each against a fresh temporary ZN_HOME passed through the env option.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const registry = require('../lib/project-registry');

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-registry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  return { opts: { env: { ZN_HOME: path.join(dir, 'zn-home') } }, project };
}

test('list returns an empty array when no registry file exists', (t) => {
  const { opts } = tempHome(t);
  assert.equal(fs.existsSync(registry.registryFile(opts)), false);
  assert.deepEqual(registry.list(opts), []);
});

test('adding one folder with a relative and an absolute spelling keeps one entry', (t) => {
  const { opts, project } = tempHome(t);
  const relative = path.relative(process.cwd(), project);
  // On Windows the temporary folder can be on another drive than the working folder; then there is no relative spelling.
  if (path.isAbsolute(relative)) { t.skip('no relative path to the temporary folder from the working folder (different drives)'); return; }
  assert.equal(registry.add(relative, 'claude-code', opts), true);
  assert.equal(registry.add(project, 'claude-code', opts), true);
  assert.deepEqual(registry.list(opts), [{ dir: project, agent: 'claude-code' }]);
});

test('removing an entry that is not listed returns true and leaves the list as it was', (t) => {
  const { opts, project } = tempHome(t);
  assert.equal(registry.remove(project, 'codex', opts), true, 'no file yet');
  assert.equal(fs.existsSync(registry.registryFile(opts)), false, 'remove does not create the file');
  assert.equal(registry.add(project, 'claude-code', opts), true);
  assert.equal(registry.remove(project, 'codex', opts), true, 'same folder, other agent');
  assert.equal(registry.remove(path.join(project, 'other'), 'claude-code', opts), true, 'other folder');
  assert.deepEqual(registry.list(opts), [{ dir: project, agent: 'claude-code' }]);
});
