'use strict';

process.env.ZN_STATS = 'off';

// Which program files auto-allow accepts, and how it reads its own files. Nothing here runs a command.

const nodeTest = require('node:test');
const ON_WINDOWS = process.platform === 'win32';
const test = (name, fn) => nodeTest(name, { skip: ON_WINDOWS && 'auto-allow is not supported on Windows (no /bin or /usr/bin)' }, fn);
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const autoAllow = require('../lib/hooks/auto-allow');
const { tempDir } = require('./helpers/tmp');

test('egrep and fgrep are not on the list, in /bin or /usr/bin', (t) => {
  const cwd = tempDir(t, 'zn-programs-');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'x\n');
  for (const name of ['egrep', 'fgrep']) {
    assert.equal(autoAllow.PROGRAMS.has(name), false);
    for (const dir of ['/bin/', '/usr/bin/']) assert.equal(autoAllow.isReadOnlyCommand(dir + name + ' x a.js', cwd), false);
  }
});

test('a program file that is a script is not trusted, also through a link', (t) => {
  const dir = tempDir(t, 'zn-programs-');
  const cwd = path.join(dir, 'proj');
  fs.mkdirSync(cwd);
  const make = (name, content) => { const f = path.join(dir, name); fs.writeFileSync(f, content, { mode: 0o755 }); return f; };
  const script = make('script', '#!/bin/sh\nexit 0\n');
  fs.symlinkSync(script, path.join(dir, 'link'));
  assert.equal(autoAllow.trustedBinary(script, cwd), false);
  assert.equal(autoAllow.trustedBinary(path.join(dir, 'link'), cwd), false);
  assert.equal(autoAllow.trustedBinary(make('binary', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0])), cwd), true);
  assert.equal(autoAllow.trustedBinary(make('empty', ''), cwd), true);
});

test('a named pipe as a settings file or as the counter does not hold the hook', (t) => {
  const home = tempDir(t, 'zn-programs-');
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  // In another process, with a limit: a read that waits for a writer fails this test instead of hanging it.
  const run = (code) => execFileSync(process.execPath, ['-e', code, require.resolve('../lib/hooks/auto-allow'), cwd, home], { encoding: 'utf8', timeout: 5000, env: { ...process.env, ZN_STATS: '' } });
  execFileSync('mkfifo', [path.join(cwd, '.claude', 'settings.local.json')]);
  assert.match(run('console.log(require(process.argv[1]).startupEnvRefusal(process.argv[2], process.argv[3]))'), /settings\.local\.json could not be read/);
  execFileSync('mkfifo', [path.join(home, 'auto-allow.json')]);
  assert.match(run('console.log(typeof require(process.argv[1]).countAllowed("s", process.argv[3]))'), /boolean/);
});
