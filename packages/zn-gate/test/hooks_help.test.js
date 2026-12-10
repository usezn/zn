'use strict';

// `zn hooks --help` lists its subcommands and the agents they accept, and
// `zn hooks install` without an interactive terminal refuses with exit code 77.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { listAdapters } = require('../lib/agents');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-hooks-help-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input: '',
    timeout: 20000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ZN_LOCAL_ONLY: 'true' },
  });
}

test('zn hooks --help exits 0 and lists install, uninstall and every agent', () => {
  const r = run(['hooks', '--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(r.stdout.includes('usage: zn hooks install|uninstall '), r.stdout);
  assert.match(r.stdout, /^  install /m);
  assert.match(r.stdout, /^  uninstall /m);
  assert.ok(r.stdout.includes('interactive terminal'), 'no terminal note');
  for (const id of listAdapters()) assert.ok(r.stdout.includes(id), id);
  assert.ok(!r.stdout.includes('COMMANDS:'), 'prints the top-level help instead');
});

test('zn hooks install without an interactive terminal exits 77 and says why', () => {
  const r = run(['hooks', 'install', 'claude-code']);
  assert.equal(r.status, 77, r.stderr);
  assert.match(r.stderr, /needs an interactive terminal/);
});
