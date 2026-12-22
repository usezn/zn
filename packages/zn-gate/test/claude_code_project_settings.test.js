'use strict';
/* Project-level Claude Code settings (.claude/settings.json, settings.local.json) that turn every hook off. */
process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const { claudeCodePolicyWarnings } = require('../lib/agents/managed-policy');

function proj(t, files = {}) {
  const root = tempDir(t, 'zn-projpol-');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(project, '.git'));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(project, '.claude', name), typeof body === 'string' ? body : JSON.stringify(body));
  fs.mkdirSync(path.join(root, 'managed'));
  return { root, project, managedDir: path.join(root, 'managed') };
}
const run = (p, cwd) => claudeCodePolicyWarnings({ managedDir: p.managedDir, projectCwd: cwd || p.project, mcp: false });

test('settings.json with disableAllHooks true warns and names the file', (t) => {
  const p = proj(t, { 'settings.json': { disableAllHooks: true } });
  const w = run(p);
  assert.equal(w.length, 1);
  assert.ok(w[0].includes(path.join(p.project, '.claude', 'settings.json')));
  assert.match(w[0], /disableAllHooks/);
  assert.match(w[0], /hooks/i);
});
test('settings.local.json true warns', (t) => {
  const w = run(proj(t, { 'settings.local.json': { disableAllHooks: true } }));
  assert.equal(w.length, 1);
  assert.match(w[0], /settings\.local\.json/);
});
test('string "true" warns', (t) => assert.equal(run(proj(t, { 'settings.json': { disableAllHooks: 'true' } })).length, 1));
test('false and missing files: no warning', (t) => {
  assert.deepEqual(run(proj(t, { 'settings.json': { disableAllHooks: false } })), []);
  assert.deepEqual(run(proj(t)), []);
});
test('without projectCwd nothing is read', (t) => {
  const p = proj(t, { 'settings.json': { disableAllHooks: true } });
  assert.deepEqual(claudeCodePolicyWarnings({ managedDir: p.managedDir, mcp: false }), []);
});
test('a subfolder of the repository reads the repository root files', (t) => {
  const p = proj(t, { 'settings.json': { disableAllHooks: true } });
  const sub = path.join(p.project, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  assert.equal(run(p, sub).length, 1);
});
test('invalid JSON warns that zn cannot tell', (t) => {
  const w = run(proj(t, { 'settings.json': '{nope' }));
  assert.equal(w.length, 1);
  assert.match(w[0], /could not read the project's Claude Code settings .*invalid JSON.*cannot tell whether they turn off its hooks/);
});
test('BOM is accepted', (t) => assert.equal(run(proj(t, { 'settings.json': '﻿{"disableAllHooks":true}' })).length, 1));
test('unreadable file warns', (t) => {
  if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) return t.skip('permissions not enforced here');
  const p = proj(t, { 'settings.json': { disableAllHooks: true } });
  fs.chmodSync(path.join(p.project, '.claude', 'settings.json'), 0);
  const w = run(p);
  assert.equal(w.length, 1);
  assert.match(w[0], /could not read the project's/);
});
test('a directory in place of the file warns', (t) => {
  const p = proj(t);
  fs.mkdirSync(path.join(p.project, '.claude', 'settings.json'));
  assert.match(run(p)[0], /could not read the project's/);
});
test('a link pointing outside the project warns and is not read', (t) => {
  const p = proj(t);
  const outside = path.join(p.root, 'outside.json');
  fs.writeFileSync(outside, JSON.stringify({ disableAllHooks: false }));
  try { fs.symlinkSync(outside, path.join(p.project, '.claude', 'settings.json')); } catch (_) { return t.skip('no symlinks here'); }
  const w = run(p);
  assert.equal(w.length, 1);
  assert.match(w[0], /link to a file outside the project/);
});
test('a link inside the project is followed', (t) => {
  const p = proj(t, { 'real.json': { disableAllHooks: true } });
  try { fs.symlinkSync(path.join(p.project, '.claude', 'real.json'), path.join(p.project, '.claude', 'settings.json')); } catch (_) { return t.skip('no symlinks here'); }
  assert.equal(run(p).length, 1);
});
test('oversized file warns', (t) => {
  const w = run(proj(t, { 'settings.json': '{"a":"' + 'x'.repeat(1024 * 1024 + 10) + '"}' }));
  assert.match(w[0], /too large/);
});
test('managed disableAllHooks is reported once, not again for the project', (t) => {
  const p = proj(t, { 'settings.json': { disableAllHooks: true } });
  fs.writeFileSync(path.join(p.managedDir, 'managed-settings.json'), JSON.stringify({ disableAllHooks: true }));
  const w = run(p);
  assert.equal(w.length, 1);
  assert.match(w[0], /organization/);
});
