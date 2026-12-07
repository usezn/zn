'use strict';
// evidence, check and stats refuse an unknown option and an extra argument with exit 2 and one plain line, the
// same cases and the same first words as the Python package (tests/test_cli_argument_errors.py in zn-gate-py).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');

const CASES = [
  [['evidence', 'verify'], 'unexpected argument "verify". Run zn-gate evidence --help for the options.'],
  [['evidence', '--verify', 'extra'], 'unexpected argument "extra". Run zn-gate evidence --help for the options.'],
  [['evidence', 'pack', 'extra'], 'unexpected argument "extra". Run zn-gate evidence --help for the options.'],
  [['check', 'extra'], 'unexpected argument "extra". Run zn-gate check --help for the options.'],
  [['evidence', '--bogus'], 'unknown option "--bogus". The options of zn-gate evidence are '],
  [['check', '--bogus'], 'unknown option "--bogus". '],
  [['stats', '--bogus'], 'unknown option "--bogus". The options of zn-gate stats are --days, --json.'],
];

for (const [args, expected] of CASES) {
  test(`${args.join(' ')} exits 2 with one plain line`, (t) => {
    const home = tempDir(t, 'zn-argerr-');
    const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: home, NO_COLOR: '1' };
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input: '', cwd: home, env, timeout: 60000 });
    assert.strictEqual(r.status, 2, r.stderr);
    assert.strictEqual(r.stdout, '');
    const lines = r.stderr.trimEnd().split('\n');
    assert.strictEqual(lines.length, 1, r.stderr);
    assert.ok(lines[0].startsWith('zn-gate: ' + expected), lines[0]);
  });
}

test('evidence pack, a value after an option and stats share are still accepted', (t) => {
  const home = tempDir(t, 'zn-argerr-');
  const env = { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: home, NO_COLOR: '1' };
  for (const args of [['stats', '--days', '5', '--json'], ['stats', 'share', 'status'], ['evidence', '--format', 'csv', '--export']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input: '', cwd: home, env, timeout: 60000 });
    assert.doesNotMatch(r.stderr, /unexpected argument|unknown option/, args.join(' ') + ': ' + r.stderr);
  }
});
