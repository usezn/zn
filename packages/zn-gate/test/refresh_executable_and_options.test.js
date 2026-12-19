'use strict';
/*
 * Two helpers of the postinstall refresh (lib/agents/refresh.js):
 *  - launcherOptions reads back the deadline options a launcher was written with, for every agent that has a launcher;
 *  - isExecutableFile decides whether the node path recorded in a launcher is kept: an executable file is kept, while a
 *    file without the execute bit or a folder is replaced by the node of this install.
 * Paths are fake or inside temporary directories.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const launcher = require('../lib/agents/launcher');
const refresh = require('../lib/agents/refresh');
const { tempDir } = require('./helpers/tmp');

const posix = process.platform !== 'win32';
const FAKE_NODE = '/opt/example/bin/node';
const FAKE_RUNNER = '/opt/example/zn-gate/lib/hooks/runner.js';
const OLD_DIGEST = '00'.repeat(32);

// The options each agent writes its launcher with (see the adapters); copilot and opencode write no launcher.
const AGENTS = [
  ['claude-code', { deadlineS: launcher.launcherDeadlineS(15), deadlineSoft: true }],
  ['antigravity', { deadlineS: launcher.launcherDeadlineS(15), deadlineSoft: true }],
  ['cursor', { deadlineS: launcher.launcherDeadlineS(30), deadlineSoft: true }],
  ['codex', { deadlineS: launcher.launcherDeadlineS(30), deadlineSoft: true }],
  ['gemini', { deadlineS: launcher.launcherDeadlineS(15), deadlineSoft: true }],
  ['zcode', { deadlineS: 120 }],
];

function script(id, opts) {
  return launcher.unixScript(id, FAKE_NODE, FAKE_RUNNER, { ...opts, runnerDigest: OLD_DIGEST, manifest: '', platform: 'linux' });
}

for (const [id, opts] of AGENTS) {
  test('launcherOptions: the ' + id + ' launcher gives back the options it was written with', () => {
    assert.deepEqual(refresh._launcherOptions(script(id, opts)), { deadlineS: opts.deadlineS, deadlineSoft: opts.deadlineSoft === true });
  });
}

test('launcherOptions: a launcher written without a deadline gives no options', () => {
  for (const [id] of AGENTS) assert.deepEqual(refresh._launcherOptions(script(id, {})), {}, id);
});

test('launcherOptions: text that is not a launcher gives no options', () => {
  assert.deepEqual(refresh._launcherOptions(''), {});
  assert.deepEqual(refresh._launcherOptions('#!/bin/sh\necho example\n'), {});
});

// A claude-code launcher written by an older package (old digest) that records `nodePath` as its node.
function setup(t, makeNode) {
  const home = tempDir(t, 'zn-refresh-exec-');
  const env = { HOME: home, ZN_HOME: path.join(home, '.zn') };
  const runner = path.join(home, 'runner.js');
  fs.writeFileSync(runner, 'process.exit(0);\n');
  const nodePath = path.join(home, 'recorded-node');
  makeNode(nodePath);
  launcher.writeLauncher('claude-code', nodePath, runner, { env, home, runnerDigest: OLD_DIGEST, manifest: '' });
  const file = launcher.launcherFile('claude-code', { env, home });
  const run = () => refresh.refreshLaunchers({ env, home, runnerPath: runner, nodePath: process.execPath, platform: 'linux' });
  const recorded = () => /^ZN_NODE='([^'\n]+)'$/m.exec(fs.readFileSync(file, 'utf8'))[1];
  return { nodePath, run, recorded };
}

test('isExecutableFile: a recorded node that is an executable file is kept', { skip: !posix && 'POSIX only: checks the POSIX execute bit and folder links' }, (t) => {
  const c = setup(t, (p) => { fs.writeFileSync(p, '#!/bin/sh\nexit 0\n'); fs.chmodSync(p, 0o755); });
  assert.deepEqual(c.run(), ['claude-code']);
  assert.equal(c.recorded(), c.nodePath);
});

test('isExecutableFile: a recorded node without the execute bit is replaced by this node', { skip: (!posix || (process.getuid && process.getuid() === 0)) && 'POSIX only: and not as root: root ignores the execute bit' }, (t) => {
  const c = setup(t, (p) => { fs.writeFileSync(p, '#!/bin/sh\nexit 0\n'); fs.chmodSync(p, 0o644); });
  assert.deepEqual(c.run(), ['claude-code']);
  assert.equal(c.recorded(), process.execPath);
});

test('isExecutableFile: a recorded node that is a folder is replaced by this node', { skip: !posix && 'POSIX only: checks the POSIX execute bit and folder links' }, (t) => {
  const c = setup(t, (p) => { fs.mkdirSync(p, { mode: 0o755 }); });
  assert.deepEqual(c.run(), ['claude-code']);
  assert.equal(c.recorded(), process.execPath);
});

test('isExecutableFile: a recorded node that does not exist is replaced by this node', { skip: !posix && 'POSIX only: checks the POSIX execute bit and folder links' }, (t) => {
  const c = setup(t, () => {});
  assert.deepEqual(c.run(), ['claude-code']);
  assert.equal(c.recorded(), process.execPath);
});
