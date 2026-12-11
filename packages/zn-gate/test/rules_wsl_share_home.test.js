'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: strings fed to evaluate(), nothing run or read. A Linux home of WSL reached from Windows through
// the WSL file share keeps the registry token rule of a home folder, and a project under it stays readable. Same
// inputs and verdicts as the Python rules (packages/zn-gate-py/tests/test_wsl_share_home.py).

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../lib/rules');

const HOMES = [
  '\\\\wsl$\\Ubuntu\\home\\pposix',
  '\\\\wsl.localhost\\Ubuntu\\home\\pposix',
  '\\\\wsl$\\Ubuntu\\root',
  '//wsl$/Ubuntu/home/pposix',
  '//wsl.localhost/Ubuntu/root',
  '\\\\WSL$\\Ubuntu\\HOME\\pposix',
];
const sep = (home) => (home.startsWith('//') ? '/' : '\\');
const blocked = (text) => evaluate(text).verdict === 'block';

test('WSL share: the registry tokens of a Linux home are refused', () => {
  for (const home of HOMES) {
    for (const name of ['.npmrc', '.pypirc', '.NPMRC']) {
      const t = 'cat ' + home + sep(home) + name;
      assert.ok(blocked(t), 'allowed: ' + t);
    }
  }
});

test('WSL share: project files under a Linux home are not refused', () => {
  for (const home of HOMES) {
    const s = sep(home);
    for (const rel of ['proj/.npmrc', 'proj/.pypirc', 'proj/notes.txt', 'notes.txt']) {
      const t = 'cat ' + home + s + rel.replace(/\//g, s);
      assert.ok(!blocked(t), 'refused: ' + t);
    }
  }
  for (const t of ['cat \\\\wsl$\\Ubuntu\\srv\\app\\.npmrc', 'cat \\\\server\\share\\home\\pposix\\.npmrc']) {
    assert.ok(!blocked(t), 'refused: ' + t);
  }
});
