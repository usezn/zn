'use strict';

// lib/agents/launcher.js: edge cases of windowsScriptCommand and unixScript that
// the other tests do not try (empty and invalid input, boundary values, error
// paths). Values are fake; files live in temporary directories.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const launcher = require('../lib/agents/launcher');
const q = require('../lib/shell-quote');

const CMD_PREFIX = q.CMD_POWERSHELL + ' -NoProfile -NonInteractive -EncodedCommand ';
const DIGEST = 'ab'.repeat(32);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-launcher-edges-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tempRunner(t) {
  const runner = path.join(tempDir(t), 'runner.js');
  fs.writeFileSync(runner, '// fake runner\n');
  return runner;
}

function decode(cmd) {
  return Buffer.from(cmd.split(' ').pop(), 'base64').toString('utf16le');
}

function line(text, name) {
  const found = text.split('\n').find((l) => l.startsWith(name + '='));
  assert.ok(found !== undefined, name + ' line missing');
  return found;
}

// windowsScriptCommand

test('windowsScriptCommand with an empty script ends with an empty encoded command', () => {
  assert.equal(launcher.windowsScriptCommand('', { cmd: true }), CMD_PREFIX);
});

test('windowsScriptCommand round-trips non-ASCII text, newlines and a NUL character', () => {
  for (const script of ['caf\u00e9 \u00fc\u00df', 'line one\r\nline two\n', 'a\u0000b', '\u{1F600} emoji', "$x = 'y'; `n \"z\""]) {
    const cmd = launcher.windowsScriptCommand(script, { cmd: true });
    assert.ok(cmd.startsWith(CMD_PREFIX), JSON.stringify(script));
    assert.match(cmd.slice(CMD_PREFIX.length), /^[A-Za-z0-9+/]*={0,2}$/, JSON.stringify(script));
    assert.equal(decode(cmd), script, JSON.stringify(script));
  }
});

test('windowsScriptCommand encodes two bytes per UTF-16 unit, so the base64 length follows the script length', () => {
  for (const n of [1, 2, 3, 4, 100, 1000]) {
    const b64 = launcher.windowsScriptCommand('x'.repeat(n), { cmd: true }).slice(CMD_PREFIX.length);
    assert.equal(b64.length, 4 * Math.ceil((2 * n) / 3), String(n));
  }
});

test('windowsScriptCommand picks the cmd.exe form only for a truthy cmd option', () => {
  const script = 'Write-Output 1';
  for (const cmd of [true, 1, 'yes']) {
    assert.ok(launcher.windowsScriptCommand(script, { cmd }).startsWith(CMD_PREFIX), String(cmd));
  }
  if (process.platform === 'win32') return;
  const plain = q.powershellExe() + ' -NoProfile -NonInteractive -EncodedCommand ';
  for (const cmd of [false, 0, '', undefined, null]) {
    assert.ok(launcher.windowsScriptCommand(script, { cmd }).startsWith(plain), String(cmd));
  }
  assert.ok(launcher.windowsScriptCommand(script).startsWith(plain));
  assert.ok(launcher.windowsScriptCommand(script, {}).startsWith(plain));
});

test('windowsScriptCommand gives the same command for the same script', () => {
  const script = launcher.projectWindowsScript('codex', 'PreToolUse');
  assert.equal(launcher.windowsScriptCommand(script, { cmd: true }), launcher.windowsScriptCommand(script, { cmd: true }));
  assert.notEqual(launcher.windowsScriptCommand(script, { cmd: true }), launcher.windowsScriptCommand(script + ' ', { cmd: true }));
});

test('windowsScriptCommand throws a TypeError for a script that is not text', () => {
  for (const script of [undefined, null, 42, true]) {
    assert.throws(() => launcher.windowsScriptCommand(script, { cmd: true }), TypeError, String(script));
  }
});

test('windowsScriptCommand throws a TypeError when the options are null', () => {
  assert.throws(() => launcher.windowsScriptCommand('x', null), TypeError);
});

// unixScript

test('unixScript starts with a sh line and names the agent in its header', (t) => {
  const runner = tempRunner(t);
  const text = launcher.unixScript('x-y', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '' });
  const lines = text.split('\n');
  assert.equal(lines[0], '#!/bin/sh');
  assert.equal(lines[1], '# Written by `zn hooks install x-y`; replaced on every install. Do not edit.');
  assert.equal(line(text, 'ZN_EVENT'), 'ZN_EVENT="${1:-}"');
});

test('unixScript gives the same text for the same input', (t) => {
  const runner = tempRunner(t);
  const opts = { runnerDigest: DIGEST, manifest: '', deadlineS: 3, platform: 'linux' };
  assert.equal(launcher.unixScript('codex', '/usr/bin/node', runner, opts), launcher.unixScript('codex', '/usr/bin/node', runner, opts));
});

test('unixScript writes no deadline for a deadline that is not a positive whole number', (t) => {
  const runner = tempRunner(t);
  for (const deadlineS of [undefined, 0, -1, 1.5, '5', NaN, Infinity, null]) {
    const text = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '', deadlineS });
    assert.doesNotMatch(text, /zn_run/, String(deadlineS));
    assert.doesNotMatch(text, /zn_term/, String(deadlineS));
    assert.match(text, /zn_cap /, String(deadlineS));
  }
});

test('unixScript writes a deadline of one second for the smallest accepted value', (t) => {
  const runner = tempRunner(t);
  const text = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '', deadlineS: 1 });
  assert.match(text, /^zn_run\(\) \{$/m);
  assert.match(text, /^zn_term\(\) \{$/m);
  assert.match(text, /with a deadline of 1 s:/);
  assert.match(text, /\/bin\/sleep 1 & ZN_SP=\$!/);
});

test('unixScript blocks without a timer unless the deadline is soft', (t) => {
  const runner = tempRunner(t);
  const strict = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '', deadlineS: 4 });
  const soft = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '', deadlineS: 4, deadlineSoft: true });
  assert.match(strict, /\[ -x \/bin\/sleep \] \|\| \{ ZN_RC=127; return 0; \}/);
  assert.match(soft, /\[ -x \/bin\/sleep \] \|\| \{ zn_cap "\$@"; return 0; \}/);
  // Without a deadline the soft option changes nothing.
  assert.equal(
    launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '' }),
    launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '', deadlineSoft: true }),
  );
});

test('unixScript writes an empty digest for a runner file that does not exist', (t) => {
  const runner = path.join(tempDir(t), 'missing', 'runner.js');
  const text = launcher.unixScript('codex', '/usr/bin/node', runner);
  assert.equal(line(text, 'ZN_SHA'), "ZN_SHA=''");
  // With no digest no manifest is made: only the runner is checked.
  assert.equal(line(text, 'ZN_FILES'), "ZN_FILES='-'");
});

test('unixScript writes "-" for an empty manifest and the manifest itself when it is valid', (t) => {
  const runner = tempRunner(t);
  const empty = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest: '' });
  assert.equal(line(empty, 'ZN_FILES'), "ZN_FILES='-'");
  const manifest = 'lib/a.js=' + 'c'.repeat(64) + ';lib/hooks/runner.js=' + 'd'.repeat(64);
  const full = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest });
  assert.equal(line(full, 'ZN_FILES'), "ZN_FILES='" + manifest + "'");
});

test('unixScript makes no manifest for a runner outside a package layout', (t) => {
  const runner = tempRunner(t);
  const text = launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST });
  assert.equal(line(text, 'ZN_FILES'), "ZN_FILES='-'");
});

test('unixScript refuses a bad manifest with its text', (t) => {
  const runner = tempRunner(t);
  const bad = [
    'lib/a.js',
    'lib/a.js=' + 'c'.repeat(63),
    'lib/a.js=' + 'C'.repeat(64),
    '=' + 'c'.repeat(64),
    'lib/a b.js=' + 'c'.repeat(64),
    'lib/a.js=' + 'c'.repeat(64) + ';',
    'lib/a.js=' + 'c'.repeat(64) + ";lib/b'.js=" + 'd'.repeat(64),
  ];
  for (const manifest of bad) {
    assert.throws(() => launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: DIGEST, manifest }), { message: 'zn: bad manifest' }, manifest);
  }
});

test('unixScript checks the digest before the manifest', (t) => {
  const runner = tempRunner(t);
  assert.throws(() => launcher.unixScript('codex', '/usr/bin/node', runner, { runnerDigest: 'XY', manifest: 'bad' }), { message: 'zn: bad runner digest' });
});

test('unixScript refuses a node or runner path with a NUL character', (t) => {
  const runner = tempRunner(t);
  const msg = 'zn: a path with a NUL character cannot be passed to a command';
  assert.throws(() => launcher.unixScript('codex', '/usr/bin/no\u0000de', runner, { runnerDigest: DIGEST, manifest: '' }), { message: msg });
  assert.throws(() => launcher.unixScript('codex', '/usr/bin/node', runner + '\u0000x', { runnerDigest: DIGEST, manifest: '' }), { message: msg });
});

test('unixScript quotes an empty node path as an empty word', (t) => {
  const runner = tempRunner(t);
  const text = launcher.unixScript('codex', '', runner, { runnerDigest: DIGEST, manifest: '' });
  assert.equal(line(text, 'ZN_NODE'), "ZN_NODE=''");
});
