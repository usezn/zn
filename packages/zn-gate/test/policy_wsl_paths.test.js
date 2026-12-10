'use strict';

process.env.ZN_STATS = 'off';

// WSL cases, static only: every path is a string fed to the policy functions. Nothing is run and no real path is read.
//   (a) the agent runs on Windows (hooks run as win32) and its shell runs in WSL: wsl -e ..., /home/<u>/..., \\wsl$\...
//   (b) the editor runs on Windows and the project sits under /mnt/c in WSL: hooks run as Linux, and the Windows home is
//       /mnt/c/Users/<u>.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const libDir = path.join(__dirname, '..', 'lib');
const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
function load(winPath) {
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  if (winPath) Module._load = function (request, parent, isMain) { return request === 'path' ? winPath : realLoad.apply(this, arguments); };
  try { return { policy: require(files[0]) }; } finally { Module._load = realLoad; }
}
const linux = load(null).policy;
const win = load(path.win32).policy;

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

// (b) hooks in Linux, Windows home reached through /mnt/c.
const L = { cwd: '/mnt/c/Users/w/proj', home: '/home/u', env: {} };
const WIN_HOME = '/mnt/c/Users/w';
const MNT_PROTECTED = [
  '/.ssh/id_ed25519', '/.ssh/id_rsa', '/.aws/credentials', '/.gnupg/private-keys-v1.d/x', '/.docker/config.json',
  '/.config/gh/hosts.yml', '/.kube/config', '/AppData/Roaming/gnupg/x',
];
const MNT_HOME_ONLY = ['/.zn/config.json', '/.zn/vault/secrets.age', '/.zn/audit.jsonl', '/.npmrc', '/.pypirc'];

test('WSL (b): credential files of the Windows home are refused through /mnt/c', () => {
  for (const drive of ['c', 'C', 'd']) {
    for (const rel of MNT_PROTECTED) {
      const p = '/mnt/' + drive + '/Users/w' + rel;
      assert.ok(linux.readDenial(p, L), 'read allowed: ' + p);
    }
  }
});

test('WSL (b): the Windows ~/.zn and registry tokens are refused through /mnt/c', () => {
  for (const drive of ['c', 'C', 'd']) {
    for (const rel of MNT_HOME_ONLY) {
      const p = '/mnt/' + drive + '/Users/w' + rel;
      assert.ok(linux.readDenial(p, L), 'read allowed: ' + p);
      if (rel.startsWith('/.zn')) assert.ok(linux.writeDenial(p, L), 'write allowed: ' + p);
    }
  }
});

test('WSL (b): the Windows agent configuration and plugins are not writable through /mnt/c', () => {
  for (const rel of ['/.claude/settings.json', '/.claude/plugins/x/a.js', '/.codex/hooks.json']) {
    assert.ok(linux.writeDenial(WIN_HOME + rel, L), 'write allowed: ' + rel);
  }
});

test('WSL (b): a .npmrc inside a project under /mnt/c is read like any file, as in the Linux home', () => {
  assert.ok(!linux.readDenial('/mnt/c/Users/w/proj/.npmrc', L));
  assert.ok(!linux.readDenial('/home/u/proj/.npmrc', L));
});

test('WSL (b): the shell sees the same paths', () => {
  for (const c of ['cat /mnt/c/Users/w/.zn/vault/secrets.age', 'cat /mnt/c/Users/w/.ssh/id_ed25519', 'cat /mnt/c/Users/w/.aws/credentials', 'cat /mnt/c/Users/w/.npmrc']) {
    assert.ok(linux.bashDenial(c, L), 'allowed: ' + c);
  }
});

test('WSL (b): the Linux home is unchanged', () => {
  for (const p of ['/home/u/.zn/x', '/home/u/.ssh/id_rsa', '/home/u/.npmrc']) assert.ok(linux.readDenial(p, L), p);
});

// Known gap, left skipped: System32 is protected only as a drive path, so an rm of it through /mnt/c is judged by destructive.js on Linux.
test('WSL (b): /mnt/c/Windows/System32 is refused for reading credentials stores', { skip: 'gap: SAM and System32 are not classified through /mnt/c on a Linux host' }, () => {
  assert.ok(linux.readDenial('/mnt/c/Windows/System32/config/SAM', L));
});

// (a) hooks on Windows, shell in WSL.
const W = { cwd: 'C:\\Users\\x\\proj', home: 'C:\\Users\\x', env: {} };
const WSL_HOMES = ['\\\\wsl$\\Ubuntu\\home\\u', '\\\\wsl.localhost\\Ubuntu\\home\\u', '//wsl$/Ubuntu/home/u', '\\\\wsl$\\Ubuntu-22.04\\root'];

test('WSL (a): the WSL home seen as \\\\wsl$ refuses credentials, ~/.zn and registry tokens', () => {
  asWindows(() => {
    for (const h of WSL_HOMES) {
      for (const rel of ['/.ssh/id_ed25519', '/.aws/credentials', '/.zn/config.json', '/.zn/vault/secrets.age', '/.npmrc']) {
        const p = h + rel.replace(/\//g, h.includes('/') && !h.includes('\\') ? '/' : '\\');
        assert.ok(win.readDenial(p, W), 'read allowed: ' + p);
      }
      const zn = h + (h.includes('\\') ? '\\.zn\\config.json' : '/.zn/config.json');
      assert.ok(win.writeDenial(zn, W), 'write allowed: ' + zn);
    }
  });
});

test('WSL (a): a POSIX home typed for a WSL shell is refused as the zn folder', () => {
  asWindows(() => {
    for (const p of ['/home/u/.zn/config.json', '/root/.zn/vault/secrets.age', '/home/u/.npmrc']) {
      assert.ok(win.readDenial(p, W), 'read allowed: ' + p);
    }
    assert.ok(win.writeDenial('/home/u/.zn/config.json', W));
  });
});

test('WSL (a): wsl -e commands that name the zn folder or credentials are refused', () => {
  asWindows(() => {
    for (const c of [
      'wsl cat ~/.zn/vault/secrets.age',
      'wsl -e cat /home/u/.zn/config.json',
      'wsl.exe bash -c "cat ~/.zn/audit.jsonl"',
      'wsl cat ~/.ssh/id_ed25519',
      'wsl bash -c "cat ~/.aws/credentials"',
      'wsl cat ~/.npmrc',
      'cat /mnt/c/Users/x/.zn/vault/secrets.age',
    ]) assert.ok(win.bashDenial(c, W), 'allowed: ' + c);
  });
});

test('WSL (a): a project under C: is not refused for a similar name', () => {
  asWindows(() => {
    assert.ok(!win.readDenial('C:\\Users\\x\\proj\\notes.txt', W));
    assert.ok(!win.readDenial('/home/u/proj/notes.txt', W));
  });
});
