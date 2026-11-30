'use strict';
// zn-gate check never says a hook protects a folder when the hook was not run. Without Git Bash on Windows the
// hook cannot start, so the agent is "NOT protected" with the fix, and the protection lines are not printed.
// Fictional home and folders in temporary directories; the Windows case mocks the platform in a child process.
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const check = require('../lib/check');
const { tempDir } = require('./helpers/tmp');

const PKG = path.resolve(__dirname, '..');

function reportOf(results) {
  const lines = [];
  const code = check.report({ results, removed: true, warnings: [] }, (s) => lines.push(s));
  return { text: lines.join(''), code };
}

test('a hook that could not be run is named as not protected, with the Git Bash fix on Windows', () => {
  const f = check._internal.hookNotRunFault('codex', 'win32');
  assert.match(f.problem, /the hook could not be run here: Git Bash was not found/);
  assert.match(f.fix, /install Git for Windows \(or set CLAUDE_CODE_GIT_BASH_PATH/);
});

test('a hook that could not be run elsewhere says the program was not found, with the reinstall fix', () => {
  const f = check._internal.hookNotRunFault('codex', 'linux');
  assert.match(f.problem, /the program that runs it was not found/);
  assert.match(f.fix, /npm install -g zn-gate/);
});

test('the report prints no protection claim for a hook that did not run', () => {
  const { text, code } = reportOf([{
    name: 'Codex CLI', state: 'not-protected', checked: true, notes: [], message: 'Your agent would be told: x',
    problem: 'the hook could not be run here: Git Bash was not found', fix: 'install Git for Windows',
  }]);
  assert.match(text, /X  Codex CLI    NOT protected: the hook could not be run here/);
  assert.match(text, /To fix it, install Git for Windows/);
  assert.doesNotMatch(text, /\n  OK /);
  assert.doesNotMatch(text, /cannot read secret files/);
  assert.doesNotMatch(text, /Your agent would be told/);
  assert.strictEqual(code, 1);
});

test('the report still prints the protection claim for a hook that ran and passed', () => {
  const { text, code } = reportOf([{
    name: 'Codex CLI', state: 'protected', checked: true, notes: [], message: 'blocked', problem: '', fix: '',
  }]);
  assert.match(text, /  OK Codex CLI    blocked the .env file/);
  assert.match(text, /Your agent cannot read secret files/);
  assert.strictEqual(code, 0);
});

test('check on Windows without Git Bash reports the hook as not run, not as OK', { skip: process.platform === 'win32' && 'the case mocks a Linux install' }, (t) => {
  const home = tempDir(t, 'zn-check-win-home-');
  const cwd = tempDir(t, 'zn-check-win-cwd-');
  const script = `
    const path = require('path');
    const { getAdapter } = require(path.join(process.argv[1], 'lib/agents'));
    const env = { HOME: process.argv[2], USERPROFILE: process.argv[2], PATH: '/usr/bin:/bin', ZN_STATS: 'off' };
    getAdapter('codex').install({ scope: 'user', home: process.argv[2], env, nodePath: process.execPath,
      runnerPath: path.join(process.argv[1], 'lib/hooks/runner.js'), mcp: false });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const check = require(path.join(process.argv[1], 'lib/check'));
    check.check({ home: process.argv[2], env, cwd: process.argv[3], live: true }).then((out) => {
      const lines = [];
      check.report(out, (s) => lines.push(s));
      process.stdout.write(lines.join(''));
    });`;
  const r = spawnSync(process.execPath, ['-e', script, PKG, home, cwd], { encoding: 'utf8', timeout: 90000 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /X  Codex CLI    NOT protected: the hook could not be run here: Git Bash was not found/);
  assert.doesNotMatch(r.stdout, /OK Codex CLI/);
  assert.doesNotMatch(r.stdout, /cannot read secret files/);
});
