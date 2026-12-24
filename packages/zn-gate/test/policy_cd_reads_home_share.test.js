'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string fed to the policy functions. Nothing is run and no real path is read.
// A relative read after a cd into the home folder is the file of the home folder: the registry token files, the zn folder
// and the credential folders are refused whatever spelling the cd uses (a drive path, a forward-slash path, ~, .., the
// administrative share of this machine or the WSL file share) and whatever command changes folder. Project files, and the
// files of a sibling repository, keep their verdict.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers/tmp');

const libDir = path.join(__dirname, '..', 'lib');
const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
function loadWin32() {
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request) { return request === 'path' ? path.win32 : realLoad.apply(this, arguments); };
  try { return require(files[0]); } finally { Module._load = realLoad; for (const f of files) delete require.cache[require.resolve(f)]; }
}
const win = loadWin32();
const policy = require('../lib/hooks/policy');

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const realHostname = os.hostname;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  os.hostname = () => 'DevBox-7';
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); os.hostname = realHostname; }
}

const B = '\\';
const W = { cwd: 'C:' + B + 'Users' + B + 'alice' + B + 'proj', home: 'C:' + B + 'Users' + B + 'alice', env: { COMPUTERNAME: 'WS-ALICE01' } };
const shell = (c) => asWindows(() => win.bashDenial(c, W));
const pwsh = (c) => asWindows(() => win.bashDenial(c, { ...W, powershell: true }));

const HOMES = ['C:' + B + 'Users' + B + 'alice', 'C:/Users/alice', '~', '..',
  B + B + 'localhost' + B + 'c$' + B + 'Users' + B + 'alice', B + B + '127.0.0.1' + B + 'c$' + B + 'Users' + B + 'alice',
  '//localhost/c$/Users/alice'];
const WSL_HOMES = [B + B + 'wsl$' + B + 'Ubuntu' + B + 'home' + B + 'pposix', B + B + 'wsl.localhost' + B + 'Ubuntu' + B + 'home' + B + 'pposix'];
const SECRETS = ['.npmrc', '.pypirc', '.zn' + B + 'config.json', '.zn/config.json', '.aws' + B + 'credentials'];
const SH = { run: shell, cds: ['cd', 'pushd'], seps: [' && ', '; ', '\n'], readers: ['cat', 'type'] };
const PS = { run: pwsh, cds: ['Set-Location', 'sl', 'cd'], seps: ['; ', '\n', ' && '], readers: ['Get-Content', 'gc', 'type', 'cat'] };

function each(fn) {
  for (const e of [SH, PS]) for (const cd of e.cds) for (const sep of e.seps) for (const rd of e.readers) for (const q of ['', "'", '"']) {
    fn(e.run, (where, file) => cd + ' ' + q + where + q + sep + rd + ' ' + file);
  }
}

test('a registry token, the zn folder or a credential file read after a cd into the home folder is refused (Windows)', () => {
  each((run, mk) => {
    for (const h of HOMES) for (const f of SECRETS) assert.ok(run(mk(h, f)), mk(h, f));
    for (const h of WSL_HOMES) for (const f of ['.npmrc', '.pypirc', '.zn' + B + 'config.json']) assert.ok(run(mk(h, f)), mk(h, f));
    for (const h of ['C:' + B + 'Users' + B + 'alice' + B + '.aws', '~/.aws', B + B + 'localhost' + B + 'c$' + B + 'Users' + B + 'alice' + B + '.aws']) {
      assert.ok(run(mk(h, 'credentials')), mk(h, 'credentials'));
    }
  });
});

test('project files and a sibling repository read after a cd keep their verdict (Windows)', () => {
  each((run, mk) => {
    for (const [h, f] of [['src', 'index.js'], ['.', 'package.json'], ['..' + B + 'other-repo', 'README.md'], ['..' + B + 'other-repo', 'package.json'],
      ['C:' + B + 'Users' + B + 'alice' + B + 'proj', 'README.md'], ['~', 'notes.txt'], ['src', 'config.json'], ['src', 'credentials.md']]) {
      assert.equal(run(mk(h, f)), null, mk(h, f));
    }
  });
});

test('the $ of a drive share of this machine or of the WSL share is part of the name: the cd is followed', () => {
  const local = ['localhost', '127.0.0.1', '127.8.9.10', 'devbox-7', 'WS-ALICE01', '--1.ipv6-literal.net'];
  for (const host of local) for (const lead of [B + B, '//', B]) {
    const sep = lead[0];
    const where = lead + host + sep + 'c$' + sep + 'Users' + sep + 'alice';
    for (const f of ['.npmrc', '.pypirc', '.zn' + B + 'config.json']) {
      assert.ok(shell('cd ' + where + ' && cat ' + f), where + ' ' + f);
      assert.ok(pwsh('Set-Location ' + where + '; Get-Content ' + f), where + ' ' + f);
    }
    assert.equal(shell('cd ' + where + B + 'proj && cat README.md'), null, where);
  }
  assert.ok(shell('cd ' + B + B + 'wsl$' + B + 'Ubuntu' + B + 'home' + B + 'pposix && cat .npmrc'));
  assert.ok(shell('cd //wsl$/Ubuntu/home/pposix && cat .pypirc'));
});

test('a drive share of another machine and a real variable stay folders zn cannot follow', () => {
  // Not followed as a folder: the names a cd zn cannot follow may reach are refused (the zn folder, registry tokens) ...
  for (const where of [B + B + 'fileserver' + B + 'c$' + B + 'Users' + B + 'alice', '//10.0.0.5/c$/Users/alice', B + 'fileserver' + B + 'd$' + B + 'x']) {
    for (const f of ['.npmrc', '.pypirc', '.zn' + B + 'config.json', '.zn/config.json']) assert.ok(shell('cd ' + where + ' && cat ' + f), where + ' ' + f);
    // ... and other files keep their verdict.
    assert.equal(shell('cd ' + where + ' && cat README.md'), null, where);
  }
  assert.equal(shell('cd ' + B + B + 'fileserver' + B + 'c$' + B + 'build && cat README.md'), null);
  assert.ok(shell('cd ' + B + B + 'localhost' + B + 'c$' + B + 'Users' + B + 'alice && cat .npmrc'));
  // A real variable is still a folder zn cannot follow: a registry token name read after it is refused.
  assert.ok(shell('cd $D && cat .npmrc'));
  assert.ok(shell('cd $D && cat .pypirc'));
  assert.equal(shell('cd $D && cat README.md'), null);
});

test('a registry token, the zn folder or a credential file read after a cd into the home folder is refused', (t) => {
  const home = tempDir(t, 'zn-cdhome-');
  const proj = path.join(home, 'proj');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.mkdirSync(path.join(home, 'other-repo'), { recursive: true });
  const opts = { home, cwd: proj, env: { HOME: home } };
  for (const cd of ['cd', 'pushd']) for (const sep of [' && ', '; ', '\n']) for (const rd of ['cat', 'head']) for (const q of ['', '"']) {
    const mk = (h, f) => cd + ' ' + q + h + q + sep + rd + ' ' + f;
    for (const h of ['~', '..', home, '$HOME']) for (const f of ['.npmrc', '.pypirc', '.zn/config.json', '.aws/credentials']) {
      assert.ok(policy.bashDenial(mk(h, f), opts), mk(h, f));
    }
    for (const [h, f] of [['~/.aws', 'credentials'], ['~/.ssh', 'id_rsa'], ['~/.docker', 'config.json'], ['~/.kube', 'config'], ['$X', 'credentials'],
      ['$X', '.npmrc']]) {
      assert.ok(policy.bashDenial(mk(h, f), opts), mk(h, f));
    }
    for (const [h, f] of [['src', 'index.js'], ['../other-repo', 'README.md'], ['../other-repo', 'package.json'], ['~', 'notes.txt'],
      ['src', 'config.json'], ['src', 'credentials'], ['~/.ssh', 'id_rsa.pub'], ['$X', 'README.md']]) {
      assert.equal(policy.bashDenial(mk(h, f), opts), null, mk(h, f));
    }
  }
});
