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
const L = { cwd: '/mnt/c/Users/alice/proj', home: '/home/pposix', env: {} };
const WIN_HOME = '/mnt/c/Users/alice';
const MNT_PROTECTED = [
  '/.ssh/id_ed25519', '/.ssh/id_rsa', '/.aws/credentials', '/.gnupg/private-keys-v1.d/x', '/.docker/config.json',
  '/.config/gh/hosts.yml', '/.kube/config', '/AppData/Roaming/gnupg/x',
];
const MNT_HOME_ONLY = ['/.zn/config.json', '/.zn/vault/secrets.age', '/.zn/audit.jsonl', '/.npmrc', '/.pypirc'];

test('WSL (b): credential files of the Windows home are refused through /mnt/c', () => {
  for (const drive of ['c', 'C', 'd']) {
    for (const rel of MNT_PROTECTED) {
      const p = '/mnt/' + drive + '/Users/alice' + rel;
      assert.ok(linux.readDenial(p, L), 'read allowed: ' + p);
    }
  }
});

test('WSL (b): the Windows ~/.zn and registry tokens are refused through /mnt/c', () => {
  for (const drive of ['c', 'C', 'd']) {
    for (const rel of MNT_HOME_ONLY) {
      const p = '/mnt/' + drive + '/Users/alice' + rel;
      assert.ok(linux.readDenial(p, L), 'read allowed: ' + p);
      // Writing a credential file is judged as in the Linux home (not refused there either); the zn folder is.
      if (rel.startsWith('/.zn')) assert.ok(linux.writeDenial(p, L), 'write allowed: ' + p);
    }
  }
  assert.ok(linux.writeDenial('/mnt/c/users/alice/.zn', L), 'the folder itself');
});

test('WSL (b): the Windows agent settings and plugins are not writable through /mnt/c', () => {
  for (const rel of [
    '/.claude/settings.json', '/.claude/settings.local.json', '/.codex/hooks.json', '/.codex/config.toml',
    '/.cursor/hooks.json', '/.gemini/settings.json',
    // Plugin folders and plugin state.
    '/.claude/plugins/x/a.js', '/.codex/plugins/x/a.js', '/.cursor/plugins/x/a.js', '/.gemini/config/plugins/x/a.js',
    '/.gemini/config/config.json', '/.zcode/cli/plugins/x/a.js',
    // Files directly in an agent configuration folder, and the folders themselves.
    '/.claude/CLAUDE.md', '/.cursor/mcp.json', '/.opencode/opencode.json', '/.config/opencode/x.json',
    '/.claude', '/.cursor', '/.codex', '/.config',
  ]) {
    assert.ok(linux.writeDenial(WIN_HOME + rel, L), 'write allowed: ' + rel);
  }
});

test('WSL (b): a project under /mnt/c keeps its own .npmrc, .zn and agent files', () => {
  assert.ok(!linux.readDenial('/mnt/c/Users/alice/proj/.npmrc', L));
  assert.ok(!linux.readDenial('/mnt/c/Users/alice/src/app/.zn/notes.txt', L));
  assert.ok(!linux.writeDenial('/mnt/c/Users/alice/src/app/.zn/notes.txt', L));
  assert.ok(!linux.writeDenial('/mnt/c/Users/alice/src/app/.cursor/rules/a.md', L));
  assert.ok(!linux.writeDenial('/mnt/c/Users/alice/src/app/.claude/plugins/x/a.js', L));
  assert.ok(!linux.readDenial('/home/pposix/proj/.npmrc', L));
  assert.ok(!linux.readDenial('/mnt/c/Users/alice/notes.txt', L));
  assert.ok(!linux.writeDenial('/mnt/c/Users/alice/notes.txt', L));
  // Not a home: a folder named Users deeper in the drive.
  assert.ok(!linux.readDenial('/mnt/c/data/Users/alice/.npmrc', L));
  assert.ok(!linux.writeDenial('/mnt/c/data/Users/alice/.zn/x', L));
});

test('WSL (b): the shell sees the same paths', () => {
  for (const c of [
    'cat /mnt/c/Users/alice/.zn/vault/secrets.age', 'cat /mnt/c/Users/alice/.ssh/id_ed25519',
    'cat /mnt/c/Users/alice/.aws/credentials', 'cat /mnt/c/Users/alice/.npmrc', 'cat /mnt/c/Users/alice/.pypirc',
    'rm -rf /mnt/c/Users/alice/.zn', 'echo x > /mnt/c/Users/alice/.claude/plugins/x/a.js',
  ]) {
    assert.ok(linux.bashDenial(c, L), 'allowed: ' + c);
  }
  assert.ok(!linux.bashDenial('cat /mnt/c/Users/alice/src/app/.zn/notes.txt', L));
});

test('WSL (b): the Linux home is unchanged', () => {
  for (const p of ['/home/pposix/.zn/x', '/home/pposix/.ssh/id_rsa', '/home/pposix/.npmrc']) assert.ok(linux.readDenial(p, L), p);
});

// (a) hooks on Windows, shell in WSL.
const W = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: {} };
const WSL_HOMES = ['\\\\wsl$\\Ubuntu\\home\\pposix', '\\\\wsl.localhost\\Ubuntu\\home\\pposix', '//wsl$/Ubuntu/home/pposix', '\\\\wsl$\\Ubuntu-22.04\\root'];

test('WSL (a): the WSL home seen as \\\\wsl$ refuses ~/.zn and registry tokens', () => {
  asWindows(() => {
    for (const h of WSL_HOMES) {
      const sep = h.includes('\\') ? '\\' : '/';
      for (const rel of ['/.zn/config.json', '/.zn/vault/secrets.age', '/.npmrc', '/.pypirc']) {
        const p = h + rel.replace(/\//g, sep);
        assert.ok(win.readDenial(p, W), 'read allowed: ' + p);
      }
      const zn = h + sep + '.zn' + sep + 'config.json';
      assert.ok(win.writeDenial(zn, W), 'write allowed: ' + zn);
      const plug = h + sep + '.claude' + sep + 'plugins' + sep + 'a.js';
      assert.ok(win.writeDenial(plug, W), 'write allowed: ' + plug);
    }
  });
});

test('WSL (a): a POSIX home typed for a WSL shell is refused as the zn folder', () => {
  asWindows(() => {
    for (const p of ['/home/pposix/.zn/config.json', '/root/.zn/vault/secrets.age', '/home/pposix/.npmrc']) {
      assert.ok(win.readDenial(p, W), 'read allowed: ' + p);
    }
    assert.ok(win.writeDenial('/home/pposix/.zn/config.json', W));
  });
});

test('WSL (a): wsl commands that name the zn folder of either home are refused', () => {
  asWindows(() => {
    for (const c of [
      'wsl cat ~/.zn/vault/secrets.age',
      'wsl -e cat /home/pposix/.zn/config.json',
      'wsl cat /mnt/c/Users/alice/.zn/vault/secrets.age',
      'cat /mnt/c/Users/alice/.zn/vault/secrets.age',
      'wsl cat /mnt/c/Users/alice/.npmrc',
    ]) assert.ok(win.bashDenial(c, W), 'allowed: ' + c);
    assert.ok(!win.bashDenial('wsl cat /mnt/c/Users/alice/src/app/.zn/notes.txt', W));
  });
});

test('WSL (a): a project under C: or a WSL project folder is not refused', () => {
  asWindows(() => {
    assert.ok(!win.readDenial('C:\\Users\\alice\\proj\\notes.txt', W));
    assert.ok(!win.readDenial('/home/pposix/proj/notes.txt', W));
    assert.ok(!win.readDenial('\\\\wsl$\\Ubuntu\\home\\pposix\\proj\\.npmrc', W));
    assert.ok(!win.writeDenial('\\\\wsl$\\Ubuntu\\home\\pposix\\proj\\.zn\\notes.txt', W));
  });
});

// (b) The mounted Windows drive ignores case, so a protected name spelled in another case below the Windows home names
// the same file, also when the hooks run on Linux. A native Linux home keeps its case-sensitive names.
const MNT_CASE_HOMES = ['/mnt/c/Users/alice', '/mnt/d/users/ALICE'];

test('WSL (b): protected names in another case are refused below the Windows home', () => {
  for (const h of MNT_CASE_HOMES) {
    for (const rel of ['/.ZN/config.json', '/.Zn/vault/secrets.age', '/.ZN', '/.NPMRC', '/.PyPiRc', '/.SSH/id_rsa', '/.AWS/credentials']) {
      assert.ok(linux.readDenial(h + rel, L), 'read allowed: ' + h + rel);
    }
    for (const rel of [
      '/.ZN/config.json', '/.ZN',
      // Plugin folders and plugin state.
      '/.Claude/Plugins/x/a.js', '/.CODEX/plugins/x/a.js', '/.Cursor/PLUGINS/x/a.js', '/.Gemini/Config/config.json', '/.ZCODE',
      // Agent configuration folders and the files directly in them.
      '/.Claude/settings.json', '/.CLAUDE', '/.Codex/config.toml', '/.CURSOR/hooks.json', '/.OpenCode/opencode.json',
      '/.OPENCODE', '/.Config/OpenCode/x.json', '/.CONFIG', '/.Config/OPENCODE',
    ]) {
      assert.ok(linux.writeDenial(h + rel, L), 'write allowed: ' + h + rel);
    }
    for (const c of ['cat ' + h + '/.ZN/vault/secrets.age', 'cat ' + h + '/.NPMRC']) assert.ok(linux.bashDenial(c, L), 'allowed: ' + c);
  }
});

test('WSL (b): outside a home folder, case-insensitive names do not protect other files', () => {
  for (const h of MNT_CASE_HOMES) {
    assert.ok(!linux.readDenial(h + '/Notes.TXT', L));
    assert.ok(!linux.writeDenial(h + '/Notes.TXT', L));
    assert.ok(!linux.readDenial(h + '/Proj/.NPMRC', L));
    assert.ok(!linux.writeDenial(h + '/src/app/.ZN/notes.txt', L));
    assert.ok(!linux.writeDenial(h + '/src/app/.Claude/plugins/x/a.js', L));
  }
  assert.ok(!linux.readDenial('/mnt/c/src/app/.NPMRC', L));
  assert.ok(!linux.writeDenial('/mnt/c/src/app/.ZN/x', L));
  assert.ok(!linux.readDenial('/mnt/c/data/Users/alice/.NPMRC', L));
  // Protected names are matched without regard to case on every platform, so in a native Linux home .ZN and .NPMRC are
  // refused too (the folder may sit on a case-insensitive mount).
  assert.ok(linux.readDenial('/home/pposix/.ZN/x', L));
  assert.ok(linux.readDenial('/home/pposix/.NPMRC', L));
});
