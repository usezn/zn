'use strict';
/* More gaps found by flipping one condition at a time (second pass, on top of node_shell_rule_mutation_gaps.test.js): each test
 * fails when the guard it pins is flipped or dropped. Static policy checks only; fictitious values only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

function project(t) {
  const dir = tempDir(t, 'zn-gaps2-');
  fs.writeFileSync(path.join(dir, '.env'), 'EXAMPLE_API_KEY=zn-test-fake-value-0000\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello\n');
  return { cwd: dir, home: dir, env: {} };
}
const kindOf = (p, o) => { const r = policy.classifyPath(p, o); return r ? r.kind : null; };

// ---- classifyResolved: plugin folders and early returns ---------------------------------------------------------------

test('a plugin cache folder the environment names is agent configuration', (t) => {
  const o = project(t);
  const cache = path.join(o.cwd, 'plugin-cache-example');
  const env = { CLAUDE_CODE_PLUGIN_CACHE_DIR: cache };
  assert.equal(kindOf(path.join(cache, 'demo', 'hook.js'), { ...o, env }), 'agent_config');
  assert.equal(kindOf(cache, { ...o, env }), 'agent_config');
  assert.equal(kindOf(path.join(o.cwd, 'plugin-cache-other', 'hook.js'), { ...o, env }), null);
  assert.equal(kindOf(path.join(cache, 'demo', 'hook.js'), o), null);
});

test('with a relative HOME the real home folder plugins are still agent configuration', (t) => {
  const o = project(t);
  let real;
  try { real = os.userInfo().homedir; } catch (_) { return; }
  if (!real || !path.isAbsolute(real)) return;
  const rel = { cwd: o.cwd, home: 'relative-home-example', env: {} };
  assert.equal(kindOf(path.join(real, '.claude', 'plugins', 'demo', 'hook.js'), rel), 'agent_config');
  assert.equal(kindOf(path.join(real, '.zn', 'vault.json'), rel), 'zn_state');
});

test('a public key in a credential folder is not a credential, a private key is', (t) => {
  const o = project(t);
  assert.equal(kindOf('~/.ssh/id_rsa.pub', o), null);
  assert.equal(kindOf('~/.ssh/id_rsa', o), 'credential');
});

// ---- Windows-only guards (the platform is simulated, as the other Windows tests do) -------------------------------------

function onPlatform(name, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: name, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

test('a Windows device path that names no drive is classified as unresolved', (t) => {
  const o = project(t);
  onPlatform('win32', () => {
    assert.equal(kindOf('\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\notes.txt', o), 'unresolved');
    assert.equal(kindOf('\\\\.\\PhysicalDrive0', o), 'unresolved');
    assert.notEqual(kindOf('\\\\.\\NUL', o), 'unresolved');
  });
  assert.notEqual(kindOf('notes.txt', o), 'unresolved');
});
