'use strict';

// How reach --history finds each agent's config folder (configDir, realDirBelow and lstatOrNull in
// lib/reach/history.js). The helpers are private, so they are checked through history() with a temporary
// home folder and an explicit env: the real home and the real environment are never read.
// The history files hold no secret: only whether a folder is scanned, and which files are seen, matters.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { history } = require('../lib/reach/history');
const { tempDir } = require('./helpers/tmp');

const LINE = JSON.stringify({ type: 'user', message: { content: 'nothing to see here' } }) + '\n';

function put(base, rel) {
  const abs = path.join(base, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, LINE);
  return abs;
}

// Creates a directory link; returns false where the system does not allow it (some Windows setups).
function linkDir(target, at) {
  try {
    fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (_) {
    return false;
  }
}

function linkFile(target, at) {
  try {
    fs.symlinkSync(target, at, 'file');
    return true;
  } catch (_) {
    return false;
  }
}

function agent(r, id) {
  return r.agents.find((a) => a.id === id);
}

function run(home, env = {}) {
  return history({ home, env, maxSeconds: 30 });
}

test('default folder: a home with no agent folders scans nothing and says not-found', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const r = run(home);
  for (const id of ['claude-code', 'codex']) {
    assert.equal(agent(r, id).scanned, false);
    assert.equal(agent(r, id).reason, 'not-found');
  }
  assert.deepEqual(r.incomplete, []);
  assert.equal(r.totals.files_scanned, 0);
});

test('default folder: ~/.claude and ~/.codex are found and their history files are read', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  put(home, '.claude/history.jsonl');
  put(home, '.claude/projects/-proj/s1.jsonl');
  put(home, '.codex/sessions/2026/11/01/rollout.jsonl');
  const r = run(home);
  assert.equal(agent(r, 'claude-code').scanned, true);
  assert.equal(agent(r, 'claude-code').files, 2);
  assert.equal(agent(r, 'codex').scanned, true);
  assert.equal(agent(r, 'codex').files, 1);
});

test('missing level: the config folder exists but projects/ and history.jsonl do not', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  fs.mkdirSync(path.join(home, '.claude'));
  const r = run(home);
  const a = agent(r, 'claude-code');
  assert.equal(a.scanned, true);
  assert.equal(a.files, 0);
  assert.deepEqual(r.incomplete, []);
});

test('missing level: an env folder below home whose middle level does not exist is not found', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const r = run(home, { CLAUDE_CONFIG_DIR: path.join(home, 'conf', 'claude') });
  assert.equal(agent(r, 'claude-code').scanned, false);
  assert.equal(agent(r, 'claude-code').reason, 'not-found');
  assert.deepEqual(r.incomplete, []);
});

test('file instead of folder: ~/.claude as a file is not found and nothing is listed', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  fs.writeFileSync(path.join(home, '.claude'), 'not a folder');
  const r = run(home);
  assert.equal(agent(r, 'claude-code').scanned, false);
  assert.equal(agent(r, 'claude-code').reason, 'not-found');
  assert.deepEqual(r.incomplete, []);
});

test('file instead of folder: a file at a middle level of the env folder stops the walk', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  fs.writeFileSync(path.join(home, 'conf'), 'not a folder');
  const r = run(home, { CODEX_HOME: path.join(home, 'conf', 'codex') });
  assert.equal(agent(r, 'codex').scanned, false);
  assert.equal(agent(r, 'codex').reason, 'not-found');
});

test('file instead of folder: projects/ as a file and history.jsonl as a folder are both skipped', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  fs.mkdirSync(path.join(home, '.claude', 'history.jsonl'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'projects'), 'not a folder');
  const r = run(home);
  const a = agent(r, 'claude-code');
  assert.equal(a.scanned, true);
  assert.equal(a.files, 0);
  assert.deepEqual(r.incomplete, []);
});

test('symlink: ~/.claude as a link is not followed and is listed as a link', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const elsewhere = tempDir(t, 'zn-cfg-target-');
  put(elsewhere, 'history.jsonl');
  if (!linkDir(elsewhere, path.join(home, '.claude'))) return t.skip('links are not available here');
  const r = run(home);
  assert.equal(agent(r, 'claude-code').scanned, false);
  assert.equal(agent(r, 'claude-code').files, 0);
  assert.deepEqual(r.incomplete, [{ agent: 'claude-code', file: '~/.claude', reason: 'symlink' }]);
});

test('symlink: a link at a middle level below home stops the walk', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const elsewhere = tempDir(t, 'zn-cfg-target-');
  put(elsewhere, 'codex/history.jsonl');
  if (!linkDir(elsewhere, path.join(home, 'conf'))) return t.skip('links are not available here');
  const r = run(home, { CODEX_HOME: path.join(home, 'conf', 'codex') });
  assert.equal(agent(r, 'codex').scanned, false);
  assert.equal(agent(r, 'codex').files, 0);
  // The link is listed where the walk stopped, not the folder below it.
  assert.deepEqual(r.incomplete, [{ agent: 'codex', file: '~/conf', reason: 'symlink' }]);
});

test('symlink: a link two levels down below home is listed at that level', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const elsewhere = tempDir(t, 'zn-cfg-target-');
  put(elsewhere, 'codex/history.jsonl');
  fs.mkdirSync(path.join(home, 'a'));
  if (!linkDir(elsewhere, path.join(home, 'a', 'conf'))) return t.skip('links are not available here');
  const r = run(home, { CODEX_HOME: path.join(home, 'a', 'conf', 'codex') });
  assert.equal(agent(r, 'codex').scanned, false);
  assert.equal(agent(r, 'codex').files, 0);
  assert.deepEqual(r.incomplete, [{ agent: 'codex', file: '~/a/conf', reason: 'symlink' }]);
});

test('symlink: projects/ as a link is not walked, history.jsonl as a link is listed', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const elsewhere = tempDir(t, 'zn-cfg-target-');
  put(elsewhere, '-proj/s1.jsonl');
  const real = put(elsewhere, 'real-history.jsonl');
  fs.mkdirSync(path.join(home, '.claude'));
  if (!linkDir(elsewhere, path.join(home, '.claude', 'projects'))) return t.skip('links are not available here');
  if (!linkFile(real, path.join(home, '.claude', 'history.jsonl'))) return t.skip('file links are not available here');
  const r = run(home);
  const a = agent(r, 'claude-code');
  assert.equal(a.scanned, true);
  assert.equal(a.files, 0);
  assert.deepEqual(r.incomplete, [{ agent: 'claude-code', file: '~/.claude/history.jsonl', reason: 'symlink' }]);
});

test('home with spaces: the default folder and an env folder below home are found', (t) => {
  const base = tempDir(t, 'zn-cfg-base-');
  const home = path.join(base, 'My Home Folder');
  put(home, '.claude/projects/-proj with space/s1.jsonl');
  fs.mkdirSync(path.join(home, 'conf dir', 'co dex'), { recursive: true });
  put(home, 'conf dir/co dex/history.jsonl');
  const r = run(home, { CODEX_HOME: path.join(home, 'conf dir', 'co dex') });
  assert.equal(agent(r, 'claude-code').scanned, true);
  assert.equal(agent(r, 'claude-code').files, 1);
  assert.equal(agent(r, 'codex').scanned, true);
  assert.equal(agent(r, 'codex').files, 1);
});

test('home with spaces: a link as the config folder is listed with a path relative to home', (t) => {
  const base = tempDir(t, 'zn-cfg-base-');
  const home = path.join(base, 'My Home Folder');
  fs.mkdirSync(home);
  const elsewhere = tempDir(t, 'zn-cfg-target-');
  if (!linkDir(elsewhere, path.join(home, '.codex'))) return t.skip('links are not available here');
  const r = run(home);
  assert.deepEqual(r.incomplete, [{ agent: 'codex', file: '~/.codex', reason: 'symlink' }]);
});

test('env override: a folder outside home is used as it is', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const outside = tempDir(t, 'zn-cfg-outside-');
  put(home, '.claude/history.jsonl');
  put(outside, 'history.jsonl');
  put(outside, 'projects/-proj/s1.jsonl');
  const r = run(home, { CLAUDE_CONFIG_DIR: outside });
  const a = agent(r, 'claude-code');
  assert.equal(a.scanned, true);
  // Both files come from the env folder; ~/.claude is not read.
  assert.equal(a.files, 2);
});

test('env override: a folder outside home that does not exist is not found, home is not used', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const outside = tempDir(t, 'zn-cfg-outside-');
  put(home, '.codex/history.jsonl');
  const r = run(home, { CODEX_HOME: path.join(outside, 'missing') });
  assert.equal(agent(r, 'codex').scanned, false);
  assert.equal(agent(r, 'codex').reason, 'not-found');
  assert.equal(agent(r, 'codex').files, 0);
});

test('env override: a folder outside home that is a file is not found', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const outside = tempDir(t, 'zn-cfg-outside-');
  const file = path.join(outside, 'codex');
  fs.writeFileSync(file, 'not a folder');
  const r = run(home, { CODEX_HOME: file });
  assert.equal(agent(r, 'codex').scanned, false);
  assert.deepEqual(r.incomplete, []);
});

test('env override: a folder outside home that is a link is listed with its full path', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  const outside = tempDir(t, 'zn-cfg-outside-');
  const target = tempDir(t, 'zn-cfg-target-');
  put(target, 'history.jsonl');
  const at = path.join(outside, 'codex-link');
  if (!linkDir(target, at)) return t.skip('links are not available here');
  const r = run(home, { CODEX_HOME: at });
  assert.equal(agent(r, 'codex').scanned, false);
  assert.equal(agent(r, 'codex').files, 0);
  assert.equal(r.incomplete.length, 1);
  assert.equal(r.incomplete[0].agent, 'codex');
  assert.equal(r.incomplete[0].reason, 'symlink');
  assert.equal(r.incomplete[0].file, at);
});

test('env override: a folder below home given with .. is resolved and walked from home', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  put(home, 'conf/claude/history.jsonl');
  const named = path.join(home, 'conf', 'other', '..', 'claude');
  const r = run(home, { CLAUDE_CONFIG_DIR: named });
  assert.equal(agent(r, 'claude-code').scanned, true);
  assert.equal(agent(r, 'claude-code').files, 1);
});

test('env override: an empty or non-string value falls back to the default folder', (t) => {
  const home = tempDir(t, 'zn-cfg-home-');
  put(home, '.claude/history.jsonl');
  put(home, '.codex/history.jsonl');
  const r = run(home, { CLAUDE_CONFIG_DIR: '', CODEX_HOME: 42 });
  assert.equal(agent(r, 'claude-code').scanned, true);
  assert.equal(agent(r, 'claude-code').files, 1);
  assert.equal(agent(r, 'codex').scanned, true);
  assert.equal(agent(r, 'codex').files, 1);
});

test('env override: the env folder set to home itself is used as the config folder', (t) => {
  // path.relative(home, home) is empty, so home is used directly as the config folder.
  const home = tempDir(t, 'zn-cfg-home-');
  put(home, 'history.jsonl');
  const r = run(home, { CODEX_HOME: home });
  assert.equal(agent(r, 'codex').scanned, true);
  assert.equal(agent(r, 'codex').files, 1);
});
