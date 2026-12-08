'use strict';
/*
 * A folder where an agent's settings file should be: `zn hooks install <agent>` stops before it writes anything, exits
 * non-zero and prints one plain sentence that names the path, says a folder is there instead of the settings file, and
 * says what to do. No stack trace. Checked for every adapter, at the user scope.
 * Every path is inside temporary folders; no real user config is read.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter, AGENT_IDS } = require('../lib/agents');
const { dispatch } = require('../lib/broker/cli');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function machine(t) {
  const home = tempDir(t, 'zn-folder-home-');
  const cwd = tempDir(t, 'zn-folder-cwd-');
  return { home, cwd, env: { HOME: home, USERPROFILE: home, PATH: '' } };
}

function opts(m) {
  return { scope: 'user', projectDir: m.cwd, home: m.home, env: m.env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false };
}

// The settings file of an agent, relative to the home folder, found by installing once in a scratch machine.
function settingsRelativeToHome(t, id) {
  const probe = machine(t);
  const file = getAdapter(id).install(opts(probe)).settings;
  return path.relative(probe.home, file);
}

// Every entry under dir, relative to dir, sorted.
function listing(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      out.push(path.relative(dir, p) + (e.isDirectory() ? '/' : ''));
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

for (const id of AGENT_IDS) {
  test('hooks install ' + id + ': a folder where the settings file should be is refused before anything is written', async (t) => {
    const rel = settingsRelativeToHome(t, id);
    const m = machine(t);
    const target = path.join(m.home, rel);
    fs.mkdirSync(target, { recursive: true });
    const before = listing(m.home);

    // The adapter refuses with a code, and its message names the path and the command, with no stack trace in it.
    assert.throws(() => getAdapter(id).install(opts(m)), (err) => {
      assert.equal(err.code, 'ZN_USAGE');
      assert.ok(err.message.includes(target), err.message);
      assert.match(err.message, /is a folder, not the settings file zn needs, so zn did not change anything: rename or remove that folder, then run '.*hooks install \S+' again\.$/);
      assert.doesNotMatch(err.message, /\n/);
      return true;
    });

    // The command exits non-zero and prints that sentence only: no stack trace, no raw EISDIR.
    let out = '';
    let err = '';
    const io = {
      cwd: m.cwd, home: m.home, env: m.env, human: true,
      stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
    };
    const code = await dispatch('hooks', ['install', id], io);
    assert.notEqual(code, 0, out + err);
    assert.ok(err.includes(target), err);
    assert.match(err, /is a folder, not the settings file zn needs/);
    assert.doesNotMatch(err, /\n\s+at /);
    assert.doesNotMatch(err, /EISDIR|illegal operation/);

    // Nothing was written: the folder is still there and nothing else in the home changed.
    assert.equal(fs.statSync(target).isDirectory(), true);
    assert.deepEqual(listing(m.home), before);
  });
}
