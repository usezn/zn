'use strict';
process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tempDir } = require('./helpers/tmp');
const cc = require('../lib/agents/claude-code');

function run(t, extra) {
  const home = tempDir(t, 'zn-gitwarn-');
  return cc.install({ scope: 'user', home, env: { HOME: home, PATH: '' }, mcp: false, claudeBin: null, nodePath: process.execPath, ...extra });
}
const has = (r) => r.warnings.some((w) => /Git for Windows/.test(w));

test('install on Windows without Git Bash warns and still installs', (t) => {
  const r = run(t, { platform: 'win32', gitBash: () => null });
  const w = r.warnings.find((x) => /Git for Windows/.test(x));
  assert.ok(w, 'warning present');
  assert.match(w, /through Git Bash/);
  assert.match(w, /zn checks nothing/);
  assert.match(w, /https:\/\/git-scm\.com\/download\/win/);
  assert.match(w, /`zn-gate check`/);
  assert.ok(r.settings);
});

test('install on Windows with Git Bash gives no Git warning', (t) => {
  assert.equal(has(run(t, { platform: 'win32', gitBash: () => 'C:\\Program Files\\Git\\bin\\bash.exe' })), false);
});

test('install on Linux gives no Git warning, and never looks for Git Bash', (t) => {
  let looked = false;
  const r = run(t, { platform: 'linux', gitBash: () => { looked = true; return null; } });
  assert.equal(has(r), false);
  assert.equal(looked, false);
});
