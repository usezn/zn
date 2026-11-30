'use strict';

// A command run from a folder that was deleted (process.cwd() fails with ENOENT and no path) says what is missing and what to
// do, in one plain line, with no stack and not the generic "a file does not exist" text.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const PRELOAD = path.join(__dirname, 'helpers', 'throw_cwd.js');
const GONE = '/gone/zn-project';
const SENTENCE = GONE + ' does not exist any more. Go to a folder that exists, then run the command again.';
const GENERIC = /(^|\n)a file does not exist, or a folder on its path is missing\./;
const JSON_FIELDS = ['agents', 'error', 'exit_code', 'node_version', 'project_rules_errors', 'protected', 'schema', 'test_folder_removed', 'warnings', 'zn_gate_version'];

function runFromGone(t, args) {
  const home = tempDir(t, 'zn-enoent-home-');
  const cwd = tempDir(t, 'zn-enoent-cwd-');
  // PWD is what the shell still reports for the folder it was started in.
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, ZN_STATS: 'off', PWD: GONE };
  return spawnSync(process.execPath, ['-r', PRELOAD, CLI, ...args], { cwd, env, encoding: 'utf8', timeout: 120000 });
}

function assertOneLine(r, exit) {
  const text = r.stdout + r.stderr;
  assert.equal(r.status, exit, text);
  assert.ok(text.includes(SENTENCE), text);
  assert.doesNotMatch(text, GENERIC);
  assert.doesNotMatch(text, /\n\s+at /);
}

test('check (text) from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['check']), 1);
});

test('check --hooks from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['check', '--hooks']), 1);
});

test('check --json from a deleted folder is one JSON object with the sentence in error, exits 1', (t) => {
  const r = runFromGone(t, ['check', '--json']);
  assert.equal(r.status, 1, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(j).sort(), JSON_FIELDS);
  assert.equal(j.error, SENTENCE);
  assert.equal(j.exit_code, 1);
  assert.equal(j.protected, false);
  assert.deepEqual(j.agents, []);
  assert.equal(r.stderr, '');
});

test('audit from a deleted folder exits 2 like a missing path', (t) => {
  const r = runFromGone(t, ['audit']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.ok(r.stderr.startsWith('zn-gate audit: ' + SENTENCE), r.stderr);
  assert.doesNotMatch(r.stderr, GENERIC);
});

test('secret list from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['secret', 'list']), 1);
});

test('run from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['run', '--', 'echo', 'hi']), 1);
});

test('init --dry-run from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['init', '--dry-run']), 1);
});

test('uninstall --dry-run from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['uninstall', '--dry-run']), 1);
});

test('analyze from a deleted folder names the folder, exits 1', (t) => {
  assertOneLine(runFromGone(t, ['analyze', '--', 'hello world']), 1);
});
