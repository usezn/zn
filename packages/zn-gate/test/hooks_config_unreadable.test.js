'use strict';

process.env.ZN_STATS = 'off';

// Hook settings from a config.json that is present but cannot be used (torn by a rewrite, garbage, not an object, not
// readable) are the strict reading, not the empty one. A missing config.json keeps the normal defaults.
// Fake values only; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const runner = require('../lib/hooks/runner');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function homeWith(t, content) {
  const home = tempDir(t, 'zn-unreadable-');
  if (content !== null) {
    fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
    fs.writeFileSync(path.join(home, '.zn', 'config.json'), content);
  }
  return home;
}

function assertStrict(hooks) {
  assert.equal(hooks.blockDestructiveCommands, true);
  assert.equal(hooks.agentInstructionWrites, 'deny');
  assert.equal(hooks.egressCheck, 'deny');
  assert.equal(hooks.strict, true);
  assert.equal(hooks.checkToolOutputInstructions, true);
  assert.equal(hooks.packageInstallCheck, 'offline');
  assert.equal(hooks.cloudCheckToolOutput, undefined, 'the cloud lookup stays off');
}

test('a config.json that does not parse gives the strict settings, not an empty config', (t) => {
  const torn = '{"hooks": {"blockDestructiveCommands": false, "egressCheck": "off"';
  for (const bad of [torn, '', '   ', '[]', 'null', '{"hooks":', 'garbage']) {
    const cfg = runner.readConfig(homeWith(t, bad));
    assertStrict(cfg.hooks);
  }
});

test('a config.json that is not readable (a folder in its place) gives the strict settings', (t) => {
  const home = tempDir(t, 'zn-unreadable-dir-');
  fs.mkdirSync(path.join(home, '.zn', 'config.json'), { recursive: true });
  assertStrict(runner.readConfig(home).hooks);
});

test('a missing config.json keeps the normal defaults', (t) => {
  const cfg = runner.readConfig(homeWith(t, null));
  assert.deepEqual(cfg, {});
  assert.equal(cfg.hooks, undefined);
});

test('a valid config.json is read as written', (t) => {
  const cfg = runner.readConfig(homeWith(t, '{"hooks":{"blockDestructiveCommands":false}}'));
  assert.equal(cfg.hooks.blockDestructiveCommands, false);
});

test('the unreadable-config line is printed once per process', (t) => {
  const home = homeWith(t, '{"hooks":');
  const code = 'const r = require(process.env.ZN_RUNNER); for (let i = 0; i < 3; i++) r.readConfig(process.env.ZN_TEST_HOME);';
  const res = spawnSync(process.execPath, ['-e', code], {
    env: Object.assign({}, process.env, { ZN_RUNNER: RUNNER, ZN_TEST_HOME: home }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stderr.split('\n').filter((l) => l.includes('strict hook settings'));
  assert.equal(lines.length, 1, res.stderr);
});
