'use strict';
// evidence options of another mode are refused with exit 2 (not ignored), and --tail and --port
// must be whole numbers in range. Each refusal names the option and the mode.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');

function run(args, extraEnv) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input: '',
    env: Object.assign({}, process.env, { NO_COLOR: '1', ZN_STATS: 'off', ZN_LOCAL_ONLY: 'true' }, extraEnv || {}),
  });
}

function refused(args, pattern) {
  const r = run(args);
  assert.strictEqual(r.status, 2, args.join(' ') + ': ' + r.stderr);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, pattern);
}

test('an export-only option with --export is refused, not ignored', () => {
  refused(['evidence', '--export', '--since', '2026-01-01'], /--since does not apply to zn-gate evidence --export/);
});

test('pack options are refused on a pack and --verify is refused on pack', () => {
  refused(['evidence', 'pack', '--out', 'x', '--verify'], /--verify does not apply to zn-gate evidence pack/);
});

test('--check takes no other option on evidence pack', () => {
  refused(['evidence', 'pack', '--check', 'x', '--out', 'y'], /--check checks an existing pack and takes no other option/);
});

test('--manifest without the export mode is refused', () => {
  refused(['evidence', '--manifest'], /--manifest does not apply to zn-gate evidence/);
});

test('--export and --verify together are refused', () => {
  refused(['evidence', '--export', '--verify'], /--export and --verify cannot be used together/);
});

test('--tail must be a whole number of 1 or more', () => {
  refused(['evidence', '--tail', 'abc'], /--tail needs a whole number of 1 or more \(got "abc"\)/);
  refused(['evidence', '--tail', '0'], /--tail needs a whole number of 1 or more \(got "0"\)/);
});

test('--port must be a whole number from 1 to 65535', () => {
  refused(['evidence', '--ui', '--port', 'abc'], /--port needs a whole number from 1 to 65535 \(got "abc"\)/);
  refused(['evidence', '--ui', '--port', '0'], /--port needs a whole number from 1 to 65535/);
  refused(['evidence', '--ui', '--port', '99999'], /--port needs a whole number from 1 to 65535 \(got "99999"\)/);
});

test('--port with the stats view is refused, and an option with no value is named', () => {
  refused(['evidence', '--port', '3100'], /--port does not apply to zn-gate evidence/);
  refused(['evidence', '--tail'], /--tail needs a value/);
});

test('an extra word after evidence is refused', () => {
  refused(['evidence', 'verify'], /unknown word "verify"/);
});

test('evidence with --tail still shows the stats view', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-evidence-mode-'));
  try {
    const r = run(['evidence', '--tail', '5'], { HOME: home, USERPROFILE: home });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /Recent Events \(last 0\)/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
