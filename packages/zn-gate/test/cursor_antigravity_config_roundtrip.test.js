'use strict';
/*
 * Cursor and Antigravity config files: what install and uninstall do to a file the user already owns.
 * Covers what test/hooks_install_uninstall_roundtrip.test.js does not: a config that did not exist before,
 * the backup taken before the first write, edits the user makes after the install, keys zn does not know,
 * values of an unexpected shape, and an uninstall with nothing of zn's in the file, and the folders an install creates.
 * Every path is inside temporary folders; no real user config is read.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('../lib/agents');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');
const USER_CMD = 'echo example-user-hook';

function machine(t) {
  const home = tempDir(t, 'zn-ca-home-');
  const cwd = tempDir(t, 'zn-ca-cwd-');
  return { home, cwd, env: { HOME: home, USERPROFILE: home, PATH: '' } };
}

function call(m, id, fn, extra = {}) {
  return getAdapter(id)[fn]({ scope: 'user', projectDir: m.cwd, home: m.home, env: m.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false, ...extra });
}

const FILES = { cursor: ['.cursor', 'hooks.json'], antigravity: ['.gemini', 'config', 'hooks.json'] };
const fileOf = (m, id) => path.join(m.home, ...FILES[id]);

// Every file and folder under home and cwd, except zn's own folder and timestamped backups.
function snapshot(m) {
  const out = {};
  const walk = (root, tag, dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (rel === '.zn' || /\.bak-zn-/.test(e.name)) continue;
      if (e.isDirectory()) { out[tag + '/' + rel + '/'] = ''; walk(root, tag, p); } else out[tag + '/' + rel] = fs.readFileSync(p).toString('latin1');
    }
  };
  walk(m.home, 'home', m.home);
  walk(m.cwd, 'cwd', m.cwd);
  return out;
}

function backups(file) {
  return fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(path.basename(file) + '.bak-zn-')).map((n) => path.join(path.dirname(file), n));
}

function seed(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const userDoc = {
  cursor: () => ({ version: 1, hooks: { afterFileEdit: [{ command: USER_CMD }], beforeShellExecution: [{ command: USER_CMD, timeout: 5, futureKey: { a: 1 } }] }, futureTopLevel: [1, 2] }),
  antigravity: () => ({ mine: { enabled: true, PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: USER_CMD, timeout: 5, futureKey: 'x' }] }], Stop: [{ command: USER_CMD }], futureKey: 7 }, futureTopLevel: { z: 1 } }),
};

for (const id of ['cursor', 'antigravity']) {
  test(id + ': a backup of the first state is written before the first change and holds the original bytes', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    const original = JSON.stringify(userDoc[id](), null, 4) + '\n';
    seed(file, original);
    const rep = call(m, id, 'install');
    assert.ok(rep.backup, 'the report names a backup');
    assert.equal(fs.readFileSync(rep.backup, 'utf8'), original);
    assert.equal(backups(file).length, 1);
  });

  test(id + ': keys zn does not know survive install (top level, inside the user\'s own entries)', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    seed(file, JSON.stringify(userDoc[id](), null, 2) + '\n');
    call(m, id, 'install');
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(after.futureTopLevel, userDoc[id]().futureTopLevel);
    if (id === 'cursor') assert.deepEqual(after.hooks.beforeShellExecution[0], userDoc.cursor().hooks.beforeShellExecution[0]);
    else assert.deepEqual(after.mine, userDoc.antigravity().mine);
  });

  test(id + ': a config that did not exist: install creates it, uninstall leaves no hook of zn\'s and no zn entry', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    assert.equal(fs.existsSync(file), false);
    const rep = call(m, id, 'install');
    assert.equal(rep.backup, null, 'nothing to back up');
    assert.ok(fs.existsSync(file));
    call(m, id, 'uninstall');
    if (fs.existsSync(file)) {
      const left = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.doesNotMatch(JSON.stringify(left), /zn|runner/);
    }
  });

  test(id + ': an edit the user makes after the install is kept by the uninstall', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    const original = JSON.stringify(userDoc[id](), null, 2) + '\n';
    seed(file, original);
    call(m, id, 'install');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.addedAfterInstall = { keep: true };
    if (id === 'cursor') doc.hooks.stop = [{ command: 'echo late-user-hook' }];
    else doc.late = { PreToolUse: [{ matcher: 'x', hooks: [{ command: 'echo late-user-hook' }] }] };
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    call(m, id, 'uninstall');
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(after.addedAfterInstall, { keep: true });
    assert.match(JSON.stringify(after), /late-user-hook/);
    assert.match(JSON.stringify(after), /example-user-hook/);
    assert.doesNotMatch(JSON.stringify(after), /runner\.js|zn-hook-/);
  });

  test(id + ': an uninstall with nothing of zn\'s in the file does not touch it and takes no backup', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    const original = JSON.stringify(userDoc[id](), null, 2) + '\n';
    seed(file, original);
    const before = snapshot(m);
    const rep = call(m, id, 'uninstall');
    assert.equal(rep.removed, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.deepEqual(snapshot(m), before);
    assert.equal(backups(file).length, 0);
  });

  test(id + ': a file with trailing commas is refused and left unchanged, with no backup', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    const jsonc = id === 'cursor' ? '{\n  "version": 1,\n  "hooks": {},\n}\n' : '{\n  "mine": { "enabled": true, },\n}\n';
    seed(file, jsonc);
    assert.throws(() => call(m, id, 'install'), /cannot parse .*left unchanged/);
    assert.throws(() => call(m, id, 'uninstall'), /cannot parse .*left unchanged/);
    assert.equal(fs.readFileSync(file, 'utf8'), jsonc);
    assert.equal(backups(file).length, 0);
  });

  test(id + ': a file with block comments is refused and left unchanged', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    const jsonc = '/* my notes */\n' + JSON.stringify(userDoc[id](), null, 2) + '\n';
    seed(file, jsonc);
    assert.throws(() => call(m, id, 'install'), /comments/);
    assert.equal(fs.readFileSync(file, 'utf8'), jsonc);
  });

  test(id + ': a symlinked config stays a symlink and the target is edited', (t) => {
    const m = machine(t);
    const file = fileOf(m, id);
    const real = path.join(m.home, 'dotfiles', 'hooks.json');
    const original = JSON.stringify(userDoc[id](), null, 2) + '\n';
    seed(real, original);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.symlinkSync(real, file); } catch (_) { t.skip('symlinks not available'); return; }
    call(m, id, 'install');
    assert.ok(fs.lstatSync(file).isSymbolicLink());
    assert.notEqual(fs.readFileSync(real, 'utf8'), original);
    call(m, id, 'uninstall');
    assert.ok(fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.readFileSync(real, 'utf8'), original);
  });
}

test('cursor: a hooks event the user set to an empty list is not removed by an uninstall with nothing of zn\'s', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  const original = JSON.stringify({ version: 1, hooks: { stop: [], afterFileEdit: [{ command: USER_CMD }] } }, null, 2) + '\n';
  seed(file, original);
  const rep = call(m, 'cursor', 'uninstall');
  assert.equal(rep.removed, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('cursor: an event holding something that is not a list is refused, not overwritten by the install', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  const original = JSON.stringify({ version: 1, hooks: { beforeShellExecution: { command: USER_CMD } } }, null, 2) + '\n';
  seed(file, original);
  assert.throws(() => call(m, 'cursor', 'install'));
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('cursor: an uninstall does not delete an event value that is not a list', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  const original = JSON.stringify({ version: 1, hooks: { beforeShellExecution: { command: USER_CMD } } }, null, 2) + '\n';
  seed(file, original);
  assert.throws(() => call(m, 'cursor', 'uninstall'), /must be a list/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('cursor: a config that did not exist comes back as no file after install and uninstall', (t) => {
  const m = machine(t);
  const before = snapshot(m);
  call(m, 'cursor', 'install');
  call(m, 'cursor', 'uninstall');
  assert.deepEqual(snapshot(m), before);
});

test('antigravity: a config that did not exist comes back as no file and no folders after install and uninstall', (t) => {
  const m = machine(t);
  const before = snapshot(m);
  call(m, 'antigravity', 'install');
  call(m, 'antigravity', 'uninstall');
  assert.deepEqual(snapshot(m), before);
});

test('antigravity: a user entry named zn-gate is never touched by install or uninstall, and zn writes its own next to it', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'antigravity');
  const own = { enabled: false, PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: USER_CMD }] }] };
  seed(file, JSON.stringify({ 'zn-gate': own }, null, 2) + '\n');
  call(m, 'antigravity', 'install');
  const mid = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(mid['zn-gate'], own);
  assert.equal(Object.keys(mid).length, 2);
  call(m, 'antigravity', 'uninstall');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'zn-gate': own });
});

test('antigravity: the hook is the documented shape (named entry, enabled, PreToolUse with matcher and handlers)', (t) => {
  const m = machine(t);
  call(m, 'antigravity', 'install');
  const doc = JSON.parse(fs.readFileSync(fileOf(m, 'antigravity'), 'utf8'));
  const entry = doc['zn-gate'];
  assert.equal(entry.enabled, true);
  assert.equal(entry.PreToolUse.length, 1);
  assert.equal(typeof entry.PreToolUse[0].matcher, 'string');
  const h = entry.PreToolUse[0].hooks[0];
  assert.equal(h.type, 'command');
  assert.equal(typeof h.command, 'string');
  assert.ok(h.timeout > 0);
});

test('cursor: the hook is the documented shape (version 1, event lists, command and timeout, failClosed only where it always answers)', (t) => {
  const m = machine(t);
  call(m, 'cursor', 'install');
  const doc = JSON.parse(fs.readFileSync(fileOf(m, 'cursor'), 'utf8'));
  assert.equal(doc.version, 1);
  for (const [event, list] of Object.entries(doc.hooks)) {
    assert.equal(list.length, 1, event);
    assert.equal(typeof list[0].command, 'string');
    assert.ok(list[0].timeout > 0);
    assert.equal(list[0].failClosed === true, ['beforeReadFile', 'beforeSubmitPrompt'].includes(event), event);
  }
});

test('cursor: a user\'s edit of zn\'s own timeout is replaced on a second install, not duplicated', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  call(m, 'cursor', 'install');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  doc.hooks.beforeShellExecution[0].timeout = 99;
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  call(m, 'cursor', 'install');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.hooks.beforeShellExecution.length, 1);
});

test('cursor: a hooks.json that existed before is kept (not deleted) when its only content is the empty shell', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  const original = JSON.stringify({ version: 1, hooks: {} }, null, 2) + '\n';
  seed(file, original);
  call(m, 'cursor', 'install');
  call(m, 'cursor', 'uninstall');
  assert.ok(fs.existsSync(file));
});

test('cursor and antigravity: folders that existed before the install stay, even when empty', (t) => {
  for (const id of ['cursor', 'antigravity']) {
    const m = machine(t);
    fs.mkdirSync(path.dirname(fileOf(m, id)), { recursive: true });
    call(m, id, 'install');
    call(m, id, 'uninstall');
    assert.ok(fs.existsSync(path.dirname(fileOf(m, id))), id);
  }
});

test('cursor: a file that gained user content after the install is kept with the folders around it', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  call(m, 'cursor', 'install');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  doc.hooks.stop = [{ command: 'echo late-user-hook' }];
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  call(m, 'cursor', 'uninstall');
  assert.match(fs.readFileSync(file, 'utf8'), /late-user-hook/);
});

test('antigravity: after install and uninstall on a bare machine detect() is false again', (t) => {
  const m = machine(t);
  call(m, 'antigravity', 'install');
  call(m, 'antigravity', 'uninstall');
  assert.equal(getAdapter('antigravity').detect({ home: m.home, env: m.env }), false);
});

test('cursor: an event that is not a list is refused by uninstall too, and the file is left alone', (t) => {
  const m = machine(t);
  const file = fileOf(m, 'cursor');
  const original = JSON.stringify({ version: 1, hooks: { preToolUse: 'x' } }, null, 2) + '\n';
  seed(file, original);
  assert.throws(() => call(m, 'cursor', 'uninstall'), /must be a list.*left unchanged/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(backups(file).length, 0);
});
