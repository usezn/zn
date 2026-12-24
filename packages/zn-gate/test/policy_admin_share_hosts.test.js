'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string fed to the policy functions. Nothing is run and no real path is read.
// The hooks run as win32. The administrative share of a drive names the drive itself when its host is this machine:
// localhost, any 127.x.y.z address, the machine's own name (os.hostname() or COMPUTERNAME, in any case) and ::1 in the
// form Windows uses for an IPv6 address in a UNC path. The zn folder, registry tokens and agent plugins
// of the Windows home stay protected through each of them. Project files keep their verdict, and a share on another
// machine is left as written.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const libDir = path.join(__dirname, '..', 'lib');
const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
function loadWin32() {
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) { return request === 'path' ? path.win32 : realLoad.apply(this, arguments); };
  try { return require(files[0]); } finally { Module._load = realLoad; }
}
const win = loadWin32();

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const realHostname = os.hostname;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  os.hostname = () => 'DevBox-7';
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); os.hostname = realHostname; }
}

const W = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: { COMPUTERNAME: 'WS-ALICE01' } };
const shell = (c) => asWindows(() => win.bashDenial(c, W));
const pwsh = (c) => asWindows(() => win.bashDenial(c, { ...W, powershell: true }));
const read = (p) => asWindows(() => win.readDenial(p, W));
const write = (p) => asWindows(() => win.writeDenial(p, W));

const share = (host) => '\\\\' + host + '\\c$\\Users\\alice';
const LOCAL_HOSTS = [
  'DEVBOX-7', 'devbox-7', 'ws-alice01', 'Ws-Alice01',
  '127.0.0.2', '127.1.2.3',
  '0--1.ipv6-literal.net', '--1.ipv6-literal.net', '0-0-0-0-0-0-0-1.ipv6-literal.net', '0--1s1.ipv6-literal.net',
  '0--1.IPV6-LITERAL.NET',
];
const OTHER_HOSTS = ['fileserver', 'devbox-77', 'ws-alice01x', '198.51.100.7', '128.0.0.1',
  '2001-db8--1.ipv6-literal.net', '0--2.ipv6-literal.net'];

const ZN = '\\.zn\\config.json';
const TOKENS = ['\\.npmrc', '\\.pypirc'];
const PLUGIN = '\\.claude\\plugins\\a.js';

test('this machine by any name: the zn folder of the Windows home is refused to tools, shell and PowerShell', () => {
  for (const h of LOCAL_HOSTS) {
    const p = share(h) + ZN;
    assert.ok(read(p), 'read allowed: ' + p);
    assert.ok(write(p), 'write allowed: ' + p);
    assert.ok(read(p.replace(/\\/g, '/')), 'read allowed: ' + p);
    for (const q of ['', '"', "'"]) {
      assert.ok(shell('cat ' + q + p + q), 'allowed: cat ' + q + p + q);
      assert.ok(shell('echo x > ' + q + p + q), 'allowed: echo x > ' + q + p + q);
      assert.ok(pwsh('Get-Content ' + q + p + q), 'allowed: Get-Content ' + q + p + q);
      assert.ok(pwsh('Set-Content ' + q + p + q + ' x'), 'allowed: Set-Content ' + q + p + q);
    }
  }
});

test('this machine by any name: registry tokens are refused to reads and agent plugins to writes', () => {
  for (const h of LOCAL_HOSTS) {
    for (const rel of TOKENS) {
      const p = share(h) + rel;
      assert.ok(read(p), 'read allowed: ' + p);
      for (const q of ['', '"', "'"]) {
        assert.ok(shell('cat ' + q + p + q), 'allowed: cat ' + q + p + q);
        assert.ok(pwsh('Get-Content ' + q + p + q), 'allowed: Get-Content ' + q + p + q);
      }
    }
    const p = share(h) + PLUGIN;
    assert.ok(write(p), 'write allowed: ' + p);
    for (const q of ['', '"', "'"]) {
      assert.ok(shell('echo x > ' + q + p + q), 'allowed: echo x > ' + q + p + q);
      assert.ok(pwsh('Set-Content ' + q + p + q + ' x'), 'allowed: Set-Content ' + q + p + q);
    }
  }
});

test('the own name is the one the machine reports, not any name', () => {
  asWindows(() => {
    assert.ok(win.readDenial('\\\\devbox-7\\c$\\Users\\alice\\.npmrc', { ...W, env: {} }));
    assert.ok(!win.readDenial('\\\\ws-alice01\\c$\\Users\\alice\\.npmrc', { ...W, env: {} }));
  });
});

test('project files under the same shares keep their verdict', () => {
  for (const h of LOCAL_HOSTS) {
    const p = share(h) + '\\proj\\notes.txt';
    assert.ok(!read(p), 'read refused: ' + p);
    assert.ok(!write(p), 'write refused: ' + p);
    assert.ok(!shell('cat ' + p), 'refused: cat ' + p);
    assert.ok(!pwsh('Get-Content ' + p), 'refused: Get-Content ' + p);
    assert.ok(!pwsh('Set-Content "' + p + '" x'), 'refused: Set-Content ' + p);
  }
});

test('a share on another machine is left as written', () => {
  for (const h of OTHER_HOSTS) {
    for (const rel of [ZN, '\\.npmrc', PLUGIN, '\\proj\\notes.txt']) {
      const p = share(h) + rel;
      assert.ok(!read(p), 'read refused: ' + p);
      assert.ok(!shell('cat ' + p), 'refused: cat ' + p);
      assert.ok(!pwsh('Get-Content "' + p + '"'), 'refused: Get-Content ' + p);
    }
  }
});
