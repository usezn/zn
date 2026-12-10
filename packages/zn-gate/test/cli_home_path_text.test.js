'use strict';

// The text output of `check` and `status` writes the home folder as "~", like `check --json`, so a pasted output
// does not carry the account name. What is checked does not change.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { getAdapter } = require('../lib/agents');
const { hideHome, report } = require('../lib/check');
const { tempDir } = require('./helpers/tmp');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function setUp(t) {
  const home = tempDir(t, 'zn-hp-home-');
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, ZN_STATS: 'off' };
  getAdapter('claude-code').install({ scope: 'user', home, env, nodePath: process.execPath, runnerPath: RUNNER, mcp: false });
  return { home, cwd: tempDir(t, 'zn-hp-cwd-'), env };
}

function run(c, args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: c.cwd, env: c.env, encoding: 'utf8', timeout: 120000 });
}

test('check and status text never print the absolute home folder', (t) => {
  const c = setUp(t);
  for (const args of [['check'], ['status']]) {
    const r = run(c, args);
    const text = r.stdout + r.stderr;
    assert.ok(text.length > 0, args[0]);
    assert.ok(!text.includes(c.home), `${args[0]} printed the home folder`);
  }
});

test('hideHome replaces the home folder with ~ and leaves other text alone', () => {
  const home = path.join(path.sep, 'home', 'example-user');
  assert.equal(hideHome(`bad file ${path.join(home, '.claude', 'settings.json')}`, home), `bad file ${path.join('~', '.claude', 'settings.json')}`);
  assert.equal(hideHome('nothing to hide', home), 'nothing to hide');
  assert.equal(hideHome(undefined, home), undefined);
});

test('check text report writes the home folder as ~ in every line', (t) => {
  const home = require('os').homedir();
  const f = path.join(home, '.example', 'hooks.json');
  const lines = [];
  report({
    results: [
      { id: 'a', name: 'Alpha', state: 'not-protected', problem: `hook file ${f} is broken`, fix: `edit ${f}`, notes: [] },
      { id: 'b', name: 'Beta', state: 'protected', message: `blocked ${f}`, notes: [`read ${f}`] },
    ],
    removed: true,
    warnings: [`see ${f}`],
  }, (s) => lines.push(s));
  const text = lines.join('');
  assert.ok(!text.includes(home));
  assert.ok(text.includes('~'));
});
