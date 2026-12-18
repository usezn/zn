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

// ---- ".." through a link, short names, brace depth ----------------------------------------------------------------------

test('".." after a link is applied to where the link leads', (t) => {
  const o = project(t);
  const skills = path.join(o.cwd, '.agents', 'skills');
  fs.mkdirSync(skills, { recursive: true });
  try { fs.symlinkSync(skills, path.join(o.cwd, 'ag')); } catch (_) { return; }
  // ag/../hooks.json is .agents/hooks.json, not hooks.json in the project root.
  assert.equal(kindOf('ag/../hooks.json', o), 'agent_config');
  assert.equal(kindOf('ag/hooks.json', o), null);
  assert.equal(kindOf('hooks.json', o), null);
});

test('a short (8.3) name that may stand for a .env file is refused, by itself or in a glob', (t) => {
  const o = project(t);
  onPlatform('win32', () => {
    assert.equal(kindOf('ENV~1', o), 'credential');
    assert.equal(kindOf('sub/ENV~1', o), 'credential');
    assert.equal(kindOf('PROGRA~1/.env*', o), 'credential');
    assert.equal(kindOf('PROGRA~1/notes.txt', o), null);
  });
});

test('a brace word of eight lists is listed and one of nine is too deep', () => {
  const list = (n) => 'x' + '{a,b}'.repeat(n);
  assert.equal(policy.expandBraces(list(8), 4096).length, 256);
  assert.equal(policy.expandBraces(list(9), 4096), null);
});
