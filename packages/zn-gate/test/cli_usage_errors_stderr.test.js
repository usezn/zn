'use strict';
// Usage errors of stats and report go to stderr and leave stdout empty, also with --json. Exit code stays 2.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-usage-stderr-test-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const run = (args) => {
  const env = { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home };
  delete env.ZN_STATS;
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env });
};

const CASES = [
  [['stats', '--days', '0', '--json'], /^Usage: zn-gate stats /],
  [['stats', '--days', '0'], /^Usage: zn-gate stats /],
  [['stats', '--bogus', '--json'], /^zn-gate: unknown option "--bogus". /],
  [['stats', 'share', 'bogus'], /^Usage: zn-gate stats share /],
  [['report', '--since', '0d'], /^Usage: zn-gate report /],
  [['report', '--since', '0d', '--json'], /^Usage: zn-gate report /],
  [['report', '--bogus', '--json'], /^Usage: zn-gate report /],
];

for (const [args, usage] of CASES) {
  test(`zn-gate ${args.join(' ')} prints the usage on stderr, nothing on stdout, exit 2`, () => {
    const r = run(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.match(r.stderr, usage, args.join(' '));
  });
}
