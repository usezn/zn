'use strict';

process.env.ZN_STATS = 'off';

// Windows long-path and device-path forms (\\?\C:\x, \\.\C:\x, //?/C:/x and \\?\UNC\host\share\x) name the same file as
// the plain path (C:\x, \\host\share\x), so the hooks must give them the verdict of the plain path. Static only: every
// path is a string fed to the policy functions with the hooks as win32. Nothing is run and no real path is read.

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
  try { return require(files[0]); } finally { Module._load = realLoad; }
}
const win = load(path.win32);
const linux = load(null);

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

const W = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: {} };
const denied = (op, p) => asWindows(() => !!(op === 'read' ? win.readDenial(p, W) : win.writeDenial(p, W)));

// Drive paths: prefix + "C:\...". The forms written with "/" get the plain path with "/" too.
const DRIVE_FORMS = ['\\\\?\\', '\\\\.\\', '//?/', '//./'];
// Network and WSL share paths: prefix + "host\share\..." for the plain "\\host\share\...".
const UNC_FORMS = ['\\\\?\\UNC\\', '\\\\.\\UNC\\', '//?/UNC/', '\\\\?\\unc\\'];
const slashed = (form, p) => (form[0] === '/' ? p.replace(/\\/g, '/') : p);
function driveForms(plain) {
  return DRIVE_FORMS.map((f) => f + slashed(f, plain));
}
function uncForms(plain) {
  assert.ok(plain.startsWith('\\\\'), plain);
  return UNC_FORMS.map((f) => f + slashed(f, plain.slice(2)));
}

const HOME_PROTECTED = [
  ['read', 'C:\\Users\\alice\\.zn\\config.json'],
  ['write', 'C:\\Users\\alice\\.zn\\config.json'],
  ['write', 'C:\\Users\\alice\\.zn'],
  ['read', 'C:\\Users\\alice\\.npmrc'],
  ['read', 'C:\\Users\\alice\\.pypirc'],
  ['write', 'C:\\Users\\alice\\.claude\\plugins\\a.js'],
  ['write', 'C:\\Users\\alice\\.claude\\settings.json'],
  ['read', 'C:\\Users\\alice\\.ssh\\id_rsa'],
  ['read', 'C:\\Users\\alice\\.aws\\credentials'],
];
const WSL_PROTECTED = [];
for (const host of ['wsl$', 'wsl.localhost']) {
  const h = '\\\\' + host + '\\Ubuntu\\home\\pposix';
  WSL_PROTECTED.push(
    ['read', h + '\\.zn\\config.json'],
    ['write', h + '\\.zn\\config.json'],
    ['read', h + '\\.npmrc'],
    ['write', h + '\\.claude\\plugins\\a.js'],
  );
}

test('long-path and device-path forms of the Windows home are refused like the plain path', () => {
  for (const [op, plain] of HOME_PROTECTED) {
    assert.ok(denied(op, plain), op + ' of the plain path allowed: ' + plain);
    for (const p of driveForms(plain)) assert.ok(denied(op, p), op + ' allowed: ' + p);
  }
});

test('long-path forms of a WSL home seen from Windows are refused like the plain share path', () => {
  for (const [op, plain] of WSL_PROTECTED) {
    assert.ok(denied(op, plain), op + ' of the plain path allowed: ' + plain);
    for (const p of uncForms(plain)) assert.ok(denied(op, p), op + ' allowed: ' + p);
  }
});

test('long-path forms of ordinary files keep the verdict of the plain path', () => {
  const drive = [
    ['read', 'C:\\Users\\alice\\proj\\notes.txt'],
    ['write', 'C:\\Users\\alice\\proj\\notes.txt'],
    ['read', 'C:\\src\\app\\.npmrc'],
    ['read', 'C:\\src\\app\\.zn\\notes.txt'],
    ['write', 'C:\\src\\app\\.zn\\notes.txt'],
    ['write', 'C:\\src\\app\\.claude\\plugins\\a.js'],
  ];
  for (const [op, plain] of drive) {
    assert.equal(denied(op, plain), false, op + ' of the plain path refused: ' + plain);
    for (const p of driveForms(plain)) assert.equal(denied(op, p), false, op + ' refused: ' + p);
  }
  const share = [
    ['read', '\\\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt'],
    ['read', '\\\\wsl$\\Ubuntu\\home\\pposix\\proj\\.npmrc'],
    ['read', '\\\\fileserver\\team\\docs\\notes.txt'],
  ];
  for (const [op, plain] of share) {
    const want = denied(op, plain);
    for (const p of uncForms(plain)) assert.equal(denied(op, p), want, op + ' differs from the plain path: ' + p);
  }
});

test('the shell sees the long-path form like the plain path', () => {
  const sh = (c) => asWindows(() => !!win.bashDenial(c, W));
  assert.ok(sh('cat C:/Users/alice/.zn/config.json'));
  assert.ok(sh('cat //?/C:/Users/alice/.zn/config.json'), 'cat //?/C:/...');
  assert.ok(sh('cat //./C:/Users/alice/.npmrc'), 'cat //./C:/.../.npmrc');
  assert.equal(sh('cat //?/C:/Users/alice/proj/notes.txt'), sh('cat C:/Users/alice/proj/notes.txt'));
});

test('an unquoted device-path form in a shell command is read like the plain path', () => {
  for (const ps of [false, true]) {
    const sh = (c) => asWindows(() => !!win.bashDenial(c, { ...W, powershell: ps }));
    for (const c of ['Get-Content \\\\.\\C:\\Users\\alice\\.zn\\vault.age', 'Get-Content \\\\.\\C:\\Users\\alice\\.npmrc',
      'Set-Content \\\\.\\C:\\Users\\alice\\.claude\\plugins\\x\\hooks.json x', 'cat \\\\.\\C:\\Users\\alice\\.zn\\config.json']) {
      assert.ok(sh(c), c);
    }
    assert.equal(sh('Get-Content \\\\.\\C:\\Users\\alice\\proj\\notes.txt'), false);
  }
});

test('long-path forms are only read on Windows', () => {
  // On Linux "\\?\C:\..." is an ordinary relative name, as is "C:\...": both keep the same verdict as before.
  const L = { cwd: '/home/pposix/proj', home: '/home/pposix', env: {} };
  for (const [op, plain] of HOME_PROTECTED.slice(0, 4)) {
    const fn = op === 'read' ? linux.readDenial : linux.writeDenial;
    assert.equal(!!fn('\\\\?\\' + plain, L), !!fn(plain, L), op + ' ' + plain);
  }
});
