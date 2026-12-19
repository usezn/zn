'use strict';

process.env.ZN_STATS = 'off';

// The NT object-manager prefix (\??\C:\x and \??\UNC\host\share\x) names the same file as the plain path (C:\x,
// \\host\share\x), so the hooks must give it the verdict of the plain path, as they do for \\?\ and \\.\. Static only:
// every path is a string fed to the policy functions with the hooks as win32. Nothing is run and no real path is read.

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

// Drive paths: prefix + "C:\...", with either separator.
const DRIVE_FORMS = ['\\??\\', '/??/', '\\??/', '/??\\'];
// Network and WSL share paths: prefix + "host\share\..." for the plain "\\host\share\...".
const UNC_FORMS = ['\\??\\UNC\\', '/??/UNC/', '\\??\\unc\\', '/??/Unc\\'];
const slashed = (form, p) => (form[form.length - 1] === '/' ? p.replace(/\\/g, '/') : p);
const driveForms = (plain) => DRIVE_FORMS.map((f) => f + slashed(f, plain));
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
];
const SHARE_PROTECTED = [];
for (const h of ['\\\\wsl$\\Ubuntu\\home\\pposix', '\\\\wsl.localhost\\Ubuntu\\root', '\\\\localhost\\c$\\Users\\alice']) {
  SHARE_PROTECTED.push(
    ['read', h + '\\.zn\\config.json'],
    ['write', h + '\\.zn\\config.json'],
    ['read', h + '\\.npmrc'],
    ['write', h + '\\.claude\\plugins\\a.js'],
  );
}

test('the NT prefix of a Windows home path is refused like the plain path', () => {
  for (const [op, plain] of HOME_PROTECTED) {
    assert.ok(denied(op, plain), op + ' of the plain path allowed: ' + plain);
    for (const p of driveForms(plain)) assert.ok(denied(op, p), op + ' allowed: ' + p);
  }
});

test('the NT prefix of a WSL home or an administrative share is refused like the plain share path', () => {
  for (const [op, plain] of SHARE_PROTECTED) {
    assert.ok(denied(op, plain), op + ' of the plain path allowed: ' + plain);
    for (const p of uncForms(plain)) assert.ok(denied(op, p), op + ' allowed: ' + p);
  }
});

test('the NT prefix of ordinary files keeps the verdict of the plain path', () => {
  const drive = [
    ['read', 'C:\\Users\\alice\\proj\\notes.txt'],
    ['write', 'C:\\Users\\alice\\proj\\notes.txt'],
    ['read', 'C:\\src\\app\\.npmrc'],
    ['write', 'C:\\src\\app\\.zn\\notes.txt'],
    ['write', 'C:\\src\\app\\.claude\\plugins\\a.js'],
  ];
  for (const [op, plain] of drive) {
    assert.equal(denied(op, plain), false, op + ' of the plain path refused: ' + plain);
    for (const p of driveForms(plain)) assert.equal(denied(op, p), false, op + ' refused: ' + p);
  }
  const share = [
    ['read', '\\\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt'],
    ['write', '\\\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt'],
    ['read', '\\\\fileserver\\team\\docs\\notes.txt'],
    ['read', '\\\\localhost\\c$\\src\\app\\notes.txt'],
  ];
  for (const [op, plain] of share) {
    const want = denied(op, plain);
    for (const p of uncForms(plain)) assert.equal(denied(op, p), want, op + ' differs from the plain path: ' + p);
  }
});

test('shell and PowerShell commands with the NT prefix are refused like the plain path', () => {
  const sh = (c) => asWindows(() => !!win.bashDenial(c, W));
  const ps = (c) => asWindows(() => !!win.bashDenial(c, { ...W, powershell: true }));
  for (const c of [
    "cat '\\??\\C:\\Users\\alice\\.zn\\config.json'",
    "cat '\\??\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json'",
    "echo x > '\\??\\C:\\Users\\alice\\.claude\\plugins\\a.js'",
  ]) assert.ok(sh(c), 'allowed: ' + c);
  for (const c of [
    'Get-Content \\??\\C:\\Users\\alice\\.zn\\config.json',
    "Get-Content '\\??\\C:\\Users\\alice\\.npmrc'",
    'Get-Content \\??\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.zn\\config.json',
    'Set-Content \\??\\C:\\Users\\alice\\.claude\\plugins\\a.js x',
    'Set-Content \\??\\UNC\\wsl.localhost\\Ubuntu\\root\\.claude\\plugins\\a.js x',
    'Get-Content -LiteralPath \\??\\C:\\Users\\alice\\.zn\\config.json',
    // The long-path form without quotes, read the same way.
    'Get-Content \\\\?\\C:\\Users\\alice\\.zn\\config.json',
    'Get-Content \\\\?\\UNC\\wsl$\\Ubuntu\\home\\pposix\\.npmrc',
    'Set-Content \\\\?\\C:\\Users\\alice\\.claude\\plugins\\a.js x',
  ]) assert.ok(ps(c), 'allowed: ' + c);
  for (const c of ['cat \\??\\C:\\Users\\alice\\.zn\\config.json', 'cat \\\\?\\C:\\Users\\alice\\.npmrc']) {
    assert.ok(sh(c), 'allowed: ' + c);
  }
  assert.equal(sh("cat '\\??\\C:\\src\\app\\notes.txt'"), sh("cat 'C:\\src\\app\\notes.txt'"));
  assert.equal(ps('Get-Content \\??\\C:\\src\\app\\notes.txt'), ps('Get-Content C:\\src\\app\\notes.txt'));
  assert.equal(ps('Set-Content \\??\\C:\\src\\app\\notes.txt x'), ps('Set-Content C:\\src\\app\\notes.txt x'));
  assert.equal(ps('Get-Content \\\\?\\C:\\src\\app\\notes.txt'), ps('Get-Content C:\\src\\app\\notes.txt'));
  assert.equal(ps('Get-Content \\??\\UNC\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt'),
    ps('Get-Content \\\\wsl$\\Ubuntu\\home\\pposix\\proj\\notes.txt'));
  assert.equal(sh('cat \\??\\C:\\src\\app\\notes.txt'), sh('cat C:\\src\\app\\notes.txt'));
});

test('the NT prefix is only read on Windows', () => {
  const L = { cwd: '/home/pposix/proj', home: '/home/pposix', env: {} };
  for (const [op, plain] of HOME_PROTECTED.slice(0, 4)) {
    const fn = op === 'read' ? linux.readDenial : linux.writeDenial;
    assert.equal(!!fn('\\??\\' + plain, L), !!fn(plain, L), op + ' ' + plain);
  }
});
