'use strict';

process.env.ZN_STATS = 'off';

// A link made on another computer, or on a Windows drive zn does not look up, would give a protected file a harmless name there: making
// one is refused. Every command is text given to the check; nothing is run. The host is a reserved example name, and Q: and Z: stand for
// drives that are not the user's. The Windows part loads the rules with the Windows path module, so it runs on any system.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { watchFar } = require('./helpers/far_spy');

const REFUSED = /^zn: this command puts a link on /;

test('a link is not made on another computer, and one that leads there is still allowed', (t) => {
  const policy = require('../lib/hooks/policy');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-links-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'app');
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.mkdirSync(path.join(home, '.aws'));
  fs.symlinkSync(path.join(home, '.aws'), path.join(cwd, 'cfg'), 'junction');
  const F = process.platform === 'win32' ? '//files.example/share/' : '/net/files.example/share/';
  const spy = watchFar();
  try {
    for (const c of ['ln -s src Fx', 'ln -sfn src Fx', 'ln src Fx', 'ln -s -t F src', 'ln -st F src', 'ln -s --target-directory=F src', 'ln -s --target-directory F src', 'sudo ln -s src Fx',
      'cp -s src Fx', 'cp --symbolic-link src Fx', 'cd F && ln -s /srv/data y', 'cd F && ln -s /srv/data', 'sh -c "ln -s src Fx"', 'true; ln -s src Fx; ls', 'link src Fx',
      'mv cfg F', 'mv cfg Fx', 'mv -t F cfg', 'mv src cfg F', 'cp -a cfg F', 'cp -R ./cfg F', 'rsync -a cfg F', 'cd src && mv ../cfg F']) {
      const cmd = c.replace(/F/g, F);
      assert.match(String(policy.bashDenial(cmd, { home, cwd })), REFUSED, cmd);
    }
    for (const c of ['ln -s Fdata data', 'ln -s src lib', 'ln -s ../src', 'cp -r src Fx', 'cp src Fx', 'mv src F', 'mv cfg other', 'mv Fx .', 'cp -a src F', 'cp -a cfg other', 'ln -s Fdata data && ls', 'echo ln -s src Fx']) {
      const cmd = c.replace(/F/g, F);
      assert.equal(policy.bashDenial(cmd, { home, cwd }), null, cmd);
    }
  } finally { spy.stop(); }
  assert.deepEqual(spy.asked, []);
});

/* The rules and the disk module as they are on Windows: both take their paths from the `path` module. */
function loadWin32() {
  const lib = path.join(__dirname, '..', 'lib');
  const wanted = [path.join(lib, 'broker', 'files.js'), path.join(lib, 'hooks', 'policy.js')];
  const before = wanted.map((f) => require.cache[f]);
  for (const f of wanted) delete require.cache[f];
  const realLoad = Module._load;
  Module._load = function (request, ...rest) { return request === 'path' ? path.win32 : realLoad.call(this, request, ...rest); };
  try {
    return { files: require(wanted[0]), policy: require(wanted[1]) };
  } finally {
    Module._load = realLoad;
    wanted.forEach((f, i) => { if (before[i]) require.cache[f] = before[i]; else delete require.cache[f]; });
  }
}

const HOME = 'C:\\Users\\x';
const O = { home: HOME, cwd: HOME + '\\proj', env: {} };

/* fn as on Windows, with the session in C:\Users\x\proj; returns the disk calls that name the drives Q: and Z:. */
function onWindows(files, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const asked = [];
  const saved = {};
  for (const n of ['existsSync', 'lstatSync', 'statSync', 'readlinkSync', 'readdirSync', 'openSync', 'readFileSync', 'accessSync', 'opendirSync', 'realpathSync']) {
    const own = saved[n] = fs[n];
    const seen = (f) => function (p, ...rest) {
      if (/^(?:[\\/]{2}[?.][\\/])?[qz]:/i.test(String(p))) { asked.push(n + ' ' + p); throw Object.assign(new Error('not there'), { code: 'ENOENT' }); }
      return f.call(fs, p, ...rest);
    };
    fs[n] = seen(own);
    if (own.native) fs[n].native = seen(own.native);
  }
  Object.defineProperty(process, 'platform', { value: 'win32' });
  files.nearTo([O.cwd]);
  try { fn(); } finally {
    files.nearTo([]);
    Object.defineProperty(process, 'platform', real);
    Object.assign(fs, saved);
  }
  return asked;
}

test('Windows: no link, junction or drive letter gives a folder of this computer another name where zn does not look', () => {
  const { files, policy } = loadWin32();
  const denied = (c, o = {}) => assert.match(String(policy.bashDenial(c, { ...O, powershell: true, ...o })), REFUSED, c);
  const passes = (c, o = {}) => assert.equal(policy.bashDenial(c, { ...O, powershell: true, ...o }), null, c);
  const asked = onWindows(files, () => {
    for (const place of ['Z:\\x', 'Z:x', 'Z:/x', '\\\\?\\Z:\\x', '\\\\files.example\\share\\x']) {
      for (const c of ['New-Item -ItemType Junction -Path PLACE -Target C:\\data', 'New-Item PLACE -ItemType SymbolicLink -Value C:\\data', 'ni -Force -Verbose PLACE -ItemType Junction -Target C:\\data',
        'New-Item -Path:PLACE -ItemType:HardLink -Value:C:\\data\\a.txt', 'cmd /c mklink /J PLACE C:\\data', 'cmd /c mklink PLACE C:\\data\\a.txt', 'cmd /c "mklink /D PLACE C:\\data"',
        'fsutil hardlink create PLACE C:\\data\\a.txt']) denied(c.replace('PLACE', () => place));
    }
    for (const place of ['/z/x', 'Z:/x', '//files.example/share/x']) denied('ln -s /c/data ' + place, { powershell: false });
    for (const go of ['cd Z:\\; ', 'cd Z:; ', 'cd "Z:\\"; ', 'Set-Location Z:\\a; ', 'pushd Z:\\\n', 'Set-Location -Path Z:\\; ']) denied(go + 'New-Item -ItemType Junction -Name y -Target C:\\data');
    for (const c of ['cd /d Z:\\ && mklink /J y C:\\data', 'Z: && mklink /J y C:\\data']) denied('cmd /c "' + c + '"');
    denied('cd /z && ln -s /c/data y', { powershell: false });
    denied('subst Z: C:\\data');
    for (const c of ['net use Z: \\\\localhost\\c$\\data', 'net use Z: \\\\localhost\\data /persistent:yes', 'net use Z: \\\\pc.example\\c$\\data', 'New-PSDrive -Persist -Name Z -PSProvider FileSystem -Root \\\\localhost\\c$\\data']) denied(c);
    for (const c of ['New-Item -ItemType Junction -Path data -Target Z:\\data', 'New-Item -ItemType Directory -Path Z:\\x', 'New-Item Z:\\x.txt', 'cmd /c mklink /J data Z:\\data', 'subst', 'subst Z: /D',
      'cmd /c "cd /d C:\\work && mklink /J y C:\\data"', 'cmd /c "cd /d C:\\work && type *.md"', 'cd Z:\\; New-Item -ItemType Directory y',
      'net use', 'net use Z: /delete', 'net use Z: \\\\files.example\\share', 'fsutil fsinfo drives', 'New-Item -ItemType Junction -Path C:\\Users\\x\\proj\\y -Target C:\\data']) passes(c);
  });
  assert.deepEqual(asked, []);
});

test('Windows: every spelling of a drive that is not the user\'s is judged by its name', () => {
  const { files, policy } = loadWin32();
  const asked = onWindows(files, () => {
    for (const p of ['Z:\\app\\.env', 'Z:/app/.env', 'z:\\app\\.env', 'Z:app\\.env', '\\\\?\\Z:\\app\\.env', '\\\\.\\Z:\\app\\.env', '/z/app/.env', '/cygdrive/z/app/.env', 'Q:\\.env']) {
      assert.match(String(policy.readDenial(p, O)), /is on drive [ZQ]:/, p);
      assert.match(String(policy.bashDenial('cat ' + p.replace(/\\/g, '/'), O)), /^zn: /, p);
      assert.equal(policy.readDenial(p.replace('.env', 'notes.txt'), O), null, p);
    }
    for (const c of ['type Z:\\app\\notes.txt', 'copy Z:\\app\\a.txt .', 'cd Z:\\app; dir']) assert.equal(policy.bashDenial(c, { ...O, powershell: true }), null, c);
    for (const name of ['ZN_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'SystemDrive', 'USERPROFILE', 'TEMP']) {
      const before = process.env[name];
      process.env[name] = 'Z:\\zn';
      try {
        files.nearTo([O.cwd]);
        assert.equal(files.farPath('Z:\\zn\\config.json'), true, name + ' does not add a drive');
      } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
    }
    files.nearTo(['Z:\\work']);
    assert.equal(files.farPath('Z:\\work\\a'), false, 'the drive the session works on');
  });
  assert.deepEqual(asked, []);
});
