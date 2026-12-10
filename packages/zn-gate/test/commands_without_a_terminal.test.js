'use strict';

// Every command below runs the way a CI job or an agent runs it: standard input closed (/dev/null),
// no terminal, CI=true, NO_COLOR=1, TERM=dumb, a throwaway home, and a 10 second limit.
// None of them may wait for input, print colour codes or a progress bar, or end with a code
// the exit-code page does not list. A command that needs a person at a terminal must say so and exit.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

function run(t, args, extra) {
  const home = tempDir(t, 'zn-noterm-home-');
  const cwd = tempDir(t, 'zn-noterm-cwd-');
  fs.writeFileSync(path.join(cwd, 'a.md'), 'hello\n');
  const env = {
    HOME: home, USERPROFILE: home, PATH: process.env.PATH,
    CI: 'true', NO_COLOR: '1', TERM: 'dumb', ZN_STATS: 'off',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
    ...(extra || {}),
  };
  return spawnSync(process.execPath, [CLI, ...args], {
    env, cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 10000,
  });
}

// [arguments, expected exit code, output is one JSON document]
const CASES = [
  [['version'], 0, false],
  [['--help'], 0, false],
  [['scan', '.'], 0, false],
  [['scan', '.', '--format', 'json'], 0, true],
  [['scan', 'no-such-folder'], 1, false],
  [['analyze', 'hello', '--local-only'], 0, true],
  [['analyze'], 1, false],
  [['test'], 0, false],
  [['stats', '--json'], 0, true],
  [['status', '--local-only'], 0, false],
  [['evidence', '--verify'], 0, false],
  [['check', '--json'], 1, true],
  [['check', '--hooks'], 0, false],
  [['init'], 1, false],
  [['uninstall'], 0, false],
  [['pins', 'approve', '--all'], 2, false],
  [['secret', 'set', 'FAKE_NAME'], 77, false],
  [['hooks', 'install', 'claude-code'], 77, false],
  [['env', 'shadow', '.env'], 77, false],
  [['connect'], 1, false],
  [['disconnect'], 1, false],
  [['unlock'], 1, false],
  [['vault', 'purge'], 1, false],
  [['hook', 'claude-code'], 2, false],
  [['mcp'], 0, false],
  [['secrets-mcp'], 0, false],
];

for (const [args, code, json] of CASES) {
  test('without a terminal: zn-gate ' + args.join(' '), (t) => {
    const r = run(t, args);
    assert.equal(r.error, undefined, 'did not finish within 10 seconds: ' + (r.error && r.error.code));
    assert.equal(r.status, code, r.stdout + r.stderr);
    const all = r.stdout + r.stderr;
    assert.doesNotMatch(all, /\u001b[\[\]]/, 'colour or terminal control codes');
    assert.doesNotMatch(all, /\r/, 'a carriage return (progress bar)');
    assert.doesNotMatch(all, /\n\s+at .*\.js:\d+/, 'a stack trace');
    if (json) JSON.parse(r.stdout);
  });
}

test('without a terminal: a command that needs one says so in words', (t) => {
  const r = run(t, ['secret', 'set', 'FAKE_NAME']);
  assert.match(r.stderr, /interactive terminal/);
});
