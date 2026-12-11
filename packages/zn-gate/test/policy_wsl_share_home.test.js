'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every path is a string fed to the policy functions. Nothing is run and no real path is read.
// The agent runs on Windows (the hooks run as win32) and reaches a Linux home of WSL through the WSL file share
// (\\wsl$\<distro>\home\<name> or \\wsl.localhost\<distro>\home\<name>, and \root for root). That home's zn folder,
// registry tokens, agent configuration and agent plugins are protected like those of the Windows home; files of a
// project under it are not.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

// policy.js takes its paths from the `path` module, so it is loaded once with path.win32 on any host. The platform flag
// is set only while a check runs.
function loadWin32() {
  const libDir = path.join(__dirname, '..', 'lib');
  const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'path') return path.win32;
    return realLoad.apply(this, arguments);
  };
  try {
    return require(files[0]);
  } finally {
    Module._load = realLoad;
  }
}
const win = loadWin32();

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

const O = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: {} };
const read = (p) => asWindows(() => win.readDenial(p, O));
const write = (p) => asWindows(() => win.writeDenial(p, O));

// The Linux homes, in every spelling of the share.
const SHARES = ['\\\\wsl$\\Ubuntu', '\\\\wsl.localhost\\Ubuntu', '//wsl$/Ubuntu', '//wsl.localhost/Ubuntu'];
const HOMES = ['\\home\\pposix', '\\root'];
function homesOf() {
  const out = [];
  for (const share of SHARES) {
    for (const h of HOMES) out.push(share.startsWith('//') ? share + h.replace(/\\/g, '/') : share + h);
  }
  return out;
}
const join = (home, rel) => home + (home.startsWith('//') ? rel.replace(/\\/g, '/') : rel);

const ZN_FILES = ['\\.zn', '\\.zn\\config.json', '\\.zn\\vault\\secrets.age', '\\.zn\\audit.jsonl'];
const TOKEN_FILES = ['\\.npmrc', '\\.pypirc'];
const PLUGIN_WRITES = [
  '\\.claude\\plugins\\a.js',
  '\\.codex\\plugins\\p\\hook.js',
  '\\.cursor\\plugins\\p\\hook.js',
  '\\.gemini\\config\\plugins\\p\\hook.js',
  '\\.gemini\\config\\config.json',
  '\\.zcode\\cli\\plugins\\p\\hook.js',
];
const AGENT_CONFIG_WRITES = [
  '\\.claude\\settings.json',
  '\\.codex\\config.toml',
  '\\.cursor\\hooks.json',
  '\\.config\\opencode\\opencode.json',
];

test('WSL share: the zn folder of a Linux home is not readable or writable', () => {
  for (const home of homesOf()) {
    for (const rel of ZN_FILES) {
      const p = join(home, rel);
      if (rel !== '\\.zn') assert.ok(read(p), 'read allowed: ' + p);
      assert.ok(write(p), 'write allowed: ' + p);
    }
  }
});

test('WSL share: the registry tokens of a Linux home are not readable', () => {
  for (const home of homesOf()) {
    for (const rel of TOKEN_FILES) {
      const p = join(home, rel);
      assert.ok(read(p), 'read allowed: ' + p);
    }
  }
});

test('WSL share: the agent plugins and plugin state of a Linux home are not writable', () => {
  for (const home of homesOf()) {
    for (const rel of PLUGIN_WRITES) {
      const p = join(home, rel);
      assert.ok(write(p), 'write allowed: ' + p);
    }
  }
});

test('WSL share: the agent configuration folders of a Linux home are not writable', () => {
  for (const home of homesOf()) {
    for (const rel of AGENT_CONFIG_WRITES) {
      const p = join(home, rel);
      assert.ok(write(p), 'write allowed: ' + p);
    }
  }
});

test('WSL share: names are matched without regard to case, as for the Windows home', () => {
  const rows = [
    ['read', '\\\\WSL$\\Ubuntu\\home\\pposix\\.ZN\\config.json'],
    ['read', '\\\\wsl.LOCALHOST\\ubuntu\\HOME\\pposix\\.Npmrc'],
    ['write', '\\\\wsl$\\Ubuntu\\Home\\pposix\\.Claude\\Plugins\\a.js'],
    ['write', '\\\\wsl$\\Ubuntu\\ROOT\\.zn\\config.json'],
  ];
  for (const [op, p] of rows) assert.ok(op === 'read' ? read(p) : write(p), op + ' allowed: ' + p);
});

// The shell readings take the first backslash of a leading \\ as an escape, so the share is also judged as \wsl$\...
const SHELL_READS = [
  'type \\\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json',
  'cat \\\\wsl.localhost\\Ubuntu\\root\\.zn\\config.json',
  'cat \'\\\\wsl$\\Ubuntu\\home\\pposix\\.npmrc\'',
  'cat "\\\\wsl$\\Ubuntu\\home\\pposix\\.pypirc"',
  'cat //wsl.localhost/Ubuntu/home/pposix/.npmrc',
];
const PS_COMMANDS = [
  'Get-Content \\\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json',
  'Get-Content \\\\wsl.localhost\\Ubuntu\\home\\pposix\\.npmrc',
  'Set-Content \\\\wsl$\\Ubuntu\\home\\pposix\\.claude\\plugins\\a.js x',
  'Set-Content \\\\wsl$\\Ubuntu\\root\\.zn\\config.json x',
];

test('WSL share: a shell command that reads the zn folder or a registry token of a Linux home is refused', () => {
  for (const cmd of SHELL_READS) assert.ok(asWindows(() => win.bashDenial(cmd, O)), 'allowed: ' + cmd);
  for (const cmd of PS_COMMANDS) assert.ok(asWindows(() => win.bashDenial(cmd, { ...O, powershell: true })), 'allowed: ' + cmd);
});

test('WSL share: a shell command on a project file under a Linux home is not refused', () => {
  for (const cmd of [
    'cat \\\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt',
    'cat //wsl$/Ubuntu/home/pposix/proj/.npmrc',
  ]) {
    assert.equal(asWindows(() => win.bashDenial(cmd, O)), null, 'refused: ' + cmd);
  }
  for (const cmd of [
    'Get-Content \\\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt',
    'Get-Content \\\\wsl$\\Ubuntu\\home\\pposix\\proj\\.npmrc',
  ]) {
    assert.equal(asWindows(() => win.bashDenial(cmd, { ...O, powershell: true })), null, 'refused: ' + cmd);
  }
});

test('WSL share: project files under a Linux home keep their verdict', () => {
  for (const home of homesOf()) {
    for (const rel of ['\\proj\\notes.txt', '\\proj\\.npmrc', '\\proj\\.pypirc', '\\proj\\.zn\\notes.txt', '\\notes.txt']) {
      const p = join(home, rel);
      assert.equal(read(p), null, 'read refused: ' + p);
    }
    for (const rel of ['\\proj\\.claude\\plugins\\a.js', '\\proj\\.npmrc']) {
      const p = join(home, rel);
      assert.equal(write(p), null, 'write refused: ' + p);
    }
  }
  // A folder of the distro that is no home, and the share itself.
  for (const p of ['\\\\wsl$\\Ubuntu\\home\\.zn\\x', '\\\\wsl$\\Ubuntu\\srv\\app\\.npmrc', '\\\\wsl$\\Ubuntu\\home\\pposix']) {
    assert.equal(read(p), null, 'read refused: ' + p);
  }
});

test('WSL share: the Windows home and the long-path forms keep their verdict', () => {
  assert.ok(read('C:\\Users\\alice\\.zn\\config.json'));
  assert.ok(read('C:\\Users\\alice\\.npmrc'));
  assert.ok(write('C:\\Users\\alice\\.claude\\plugins\\a.js'));
  assert.equal(read('C:\\Users\\alice\\proj\\notes.txt'), null);
  assert.equal(read('C:\\Users\\alice\\proj\\.npmrc'), null);
  for (const p of [
    '\\\\?\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json',
    '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\pposix\\.npmrc',
    '\\\\?\\C:\\Users\\alice\\.zn\\config.json',
  ]) {
    assert.ok(read(p), 'read allowed: ' + p);
  }
});
