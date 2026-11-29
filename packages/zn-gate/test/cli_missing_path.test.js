'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

function run(home, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input: '',
    env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home, NO_COLOR: '1', ZN_STATS: 'off', ZN_LOCAL_ONLY: 'true' }),
  });
}

function withHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-missing-path-'));
  try { fn(home); } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

for (const cmd of ['audit', 'reach']) {
  test(`${cmd} on a path that does not exist exits 2 and says so`, () => withHome((home) => {
    const missing = path.join(home, 'typo');
    const r = run(home, [cmd, missing]);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.startsWith('zn-gate ' + cmd + ': ' + (cmd === 'reach' ? missing : missing) + ' does not exist. Check the spelling'), r.stderr);
  }));

  test(`${cmd} on a file exits 2 and says it is not a folder`, () => withHome((home) => {
    const file = path.join(home, 'a-file.txt');
    fs.writeFileSync(file, 'x');
    const r = run(home, [cmd, file]);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, new RegExp('^zn-gate ' + cmd + ': .*a-file\\.txt is not a folder'));
  }));

  test(`${cmd} on a folder that cannot be read exits 2, not a clean result`, { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, () => withHome((home) => {
    const dir = path.join(home, 'locked');
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0);
    try {
      const r = run(home, [cmd, dir]);
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, new RegExp('^zn-gate ' + cmd + ': .*locked cannot be read\\. Check that your account may open it'));
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  }));
}

test('scan on a path that does not exist keeps exit 1 and names the cause and the next step', () => withHome((home) => {
  const r = run(home, ['scan', path.join(home, 'typo')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Target path does not exist: .*typo\. Nothing was scanned\. Check the spelling and the folder you run zn-gate from, then try again\./);
}));

test('scan on a folder that cannot be read keeps exit 3 and gives a next step', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, () => withHome((home) => {
  const dir = path.join(home, 'locked');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0);
  try {
    const r = run(home, ['scan', dir]);
    assert.equal(r.status, 3);
    assert.match(r.stdout, /\(cannot be read\)/);
    assert.match(r.stdout, /Next step: give your account read access to the items marked 'cannot be read'/);
  } finally {
    fs.chmodSync(dir, 0o700);
  }
}));
