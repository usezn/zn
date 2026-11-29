'use strict';
// Shared CLI events print the same message and exit with the same code in the
// npm and the Python package. The same table is checked on the Python side in
// tests/test_cli_wording_parity.py. Runs in a temporary home directory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const SCAN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-wording-scan-'));
test.after(() => fs.rmSync(SCAN_DIR, { recursive: true, force: true }));

// [name, argv (the scan folder is {scan}), exit code, first stderr line]
const EVENTS = [
  ['analyze without text', ['analyze'], 2, 'Error: Please provide text to analyze: zn-gate analyze "<text>"'],
  ['scan with an unknown --format', ['scan', '{scan}', '--format', 'xml'], 2, 'Error: --format for scan must be text, json or github'],
  ['analyze with an unknown --long-input', ['analyze', 'hello', '--long-input', 'bogus'], 2, 'Error: --long-input needs windows or off'],
  ['stats --days 0', ['stats', '--days', '0'], 2, 'Error: --days must be between 1 and 90'],
  ['stats --days 91', ['stats', '--days', '91'], 2, 'Error: --days must be between 1 and 90'],
  ['stats --days with a word', ['stats', '--days', 'abc'], 2, 'Error: --days must be between 1 and 90'],
];

function run(args) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-wording-home-'));
  try {
    const env = { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home };
    delete env.ZN_STATS;
    const argv = args.map((a) => (a === '{scan}' ? SCAN_DIR : a));
    return spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

for (const [name, args, code, message] of EVENTS) {
  test(`${name}: exit ${code} and the shared message on stderr`, () => {
    const r = run(args);
    assert.equal(r.status, code);
    assert.equal(r.stderr.split('\n')[0], message);
  });
}
