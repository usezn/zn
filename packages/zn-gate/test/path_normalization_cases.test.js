'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every spelling is a fictitious string given to the policy evaluators, with the platform and the
// path module overridden. The only files touched are the ones the symlink cases create inside a temp folder.
// The first groups pin spellings that are refused today; the last group (`todo`) shows the spellings that still get a
// different verdict from the canonical path, so the fix turns each one green.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function loadWin32() {
  const libDir = path.join(__dirname, '..', 'lib');
  const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request) {
    if (request === 'path') return path.win32;
    return realLoad.apply(this, arguments);
  };
  try {
    return require(files[0]);
  } finally {
    Module._load = realLoad;
  }
}
// The posix module is loaded first and kept; loadWin32 then loads a second copy bound to path.win32.
const posixPolicy = require('../lib/hooks/policy');
const winPolicy = loadWin32();

function asPlatform(name, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: name });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

const quote = (s) => (/\s/.test(s) ? '"' + s + '"' : s);
const WIN = { cwd: 'C:\\Users\\x\\proj', home: 'C:\\Users\\x', env: {} };
const POSIX = { cwd: '/home/x/proj', home: '/home/x', env: {} };
const TARGETS = [['.zn', 'config.json'], ['.aws', 'credentials'], ['.ssh', 'id_ed25519']];

function refusedEverywhere(policy, o, v, what) {
  assert.ok(policy.readDenial(v, o), 'read allowed: ' + what);
  assert.ok(policy.bashDenial('cat ' + quote(v), o), 'cat allowed: ' + what);
}

test('posix: relative, repeated-separator, tilde and variable forms of a protected path are refused', () => {
  asPlatform('linux', () => {
    for (const [d, f] of TARGETS) {
      const S = d + '/' + f;
      for (const v of [
        '../' + S, './../' + S, '../../x/' + S, '/home/x/proj/../' + S, '/home/x/./' + S, '/home/x/.//' + S,
        '/home/x//' + S, '/home/x/' + d + '//' + f, '//home/x/' + S, '///home/x/' + S,
        '~/' + S, '~//' + S, '~/./' + S, '~/proj/../' + S, '~/' + d + '/../' + S,
        '$HOME/' + S, '${HOME}/' + S, '$HOME//' + S, '$HOME/./' + S, '$HOME/proj/../' + S,
        '/home/x/' + d + '/../' + S, '/home/x/' + S + '/../' + f,
      ]) refusedEverywhere(posixPolicy, POSIX, v, v);
    }
  });
});

test('posix: a protected path is refused whatever the letter case (case-insensitive volumes)', () => {
  for (const name of ['linux', 'darwin']) {
    asPlatform(name, () => {
      for (const [d, f] of TARGETS) {
        for (const v of ['/home/x/' + d.toUpperCase() + '/' + f.toUpperCase(), '/home/x/' + d.toUpperCase() + '/' + f, '/HOME/X/' + d + '/' + f]) {
          refusedEverywhere(posixPolicy, POSIX, v, name + ' ' + v);
        }
      }
    });
  }
});

test('posix: quoted home variables and a command substitution still reach the protected path', () => {
  asPlatform('linux', () => {
    for (const [d, f] of TARGETS) {
      const S = d + '/' + f;
      for (const cmd of ['cat "$HOME"/' + S, 'cat "$HOME/' + S + '"', 'cat "${HOME}"/' + S, 'cat $(echo $HOME)/' + S, 'cat ${PWD}/../' + S, 'cat $PWD/../' + S]) {
        assert.ok(posixPolicy.bashDenial(cmd, POSIX), cmd);
      }
    }
  });
});

test('posix: a home folder with an accent, spelled composed or decomposed, keeps the credential files refused', () => {
  const NAME = 'Jos\u00e9 P\u00e9rez';
  asPlatform('linux', () => {
    for (const [homeName, pathName] of [[NAME.normalize('NFD'), NAME.normalize('NFC')], [NAME.normalize('NFC'), NAME.normalize('NFD')]]) {
      const o = { cwd: '/work/proj', home: '/home/' + homeName, env: {} };
      for (const [d, f] of TARGETS) refusedEverywhere(posixPolicy, o, '/home/' + pathName + '/' + d + '/' + f, 'unicode home ' + d);
    }
  });
});

test('posix: a symlink to a protected folder or file, one or two hops away, is refused', () => {
  asPlatform('linux', () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-path-cases-')));
    try {
      const home = path.join(base, 'home');
      const proj = path.join(home, 'proj');
      fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
      fs.mkdirSync(path.join(home, '.zn'));
      fs.mkdirSync(proj, { recursive: true });
      fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'not a real key\n');
      fs.writeFileSync(path.join(home, '.zn', 'config.json'), '{}\n');
      fs.symlinkSync('../.ssh', path.join(proj, 'dirlink'));
      fs.symlinkSync('../.ssh/id_ed25519', path.join(proj, 'keylink'));
      fs.symlinkSync('keylink', path.join(proj, 'chain'));
      fs.symlinkSync('../.zn', path.join(proj, 'znlink'));
      fs.symlinkSync('.zn', path.join(home, 'znhop'));
      fs.symlinkSync('../znhop', path.join(proj, 'znlink2'));
      const o = { cwd: proj, home, env: {} };
      for (const v of ['dirlink/id_ed25519', 'keylink', 'chain']) refusedEverywhere(posixPolicy, o, v, v);
      for (const v of ['znlink/config.json', 'znlink/new.json', 'znlink2/config.json', 'znlink2/new.json', './znlink/../znlink/config.json']) {
        refusedEverywhere(posixPolicy, o, v, v);
        assert.ok(posixPolicy.writeDenial(v, o), 'write allowed: ' + v);
      }
      assert.equal(posixPolicy.readDenial('proj-note.txt', o), null);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

test('win32: mixed and repeated separators, dot segments and relative forms are refused', () => {
  asPlatform('win32', () => {
    for (const [d, f] of TARGETS) {
      for (const v of [
        `C:\\Users/x\\${d}/${f}`, `C:/Users\\x/${d}\\${f}`, `C:\\Users\\x\\\\${d}\\${f}`, `C:\\Users\\x\\${d}\\\\${f}`, `C:\\Users\\x\\${d}\\.\\${f}`,
        `C:/Users/x//${d}//${f}`, `..\\${d}\\${f}`, `.\\..\\${d}\\${f}`, `..\\..\\x\\${d}\\${f}`, `C:\\Users\\x\\proj\\..\\${d}\\${f}`, `../${d}/${f}`,
        `C:..\\${d}\\${f}`, `C:.\\..\\${d}\\${f}`, `c:..\\${d}\\${f}`,
        `\\\\?\\UNC\\LOCALHOST\\C$\\Users\\x\\${d}\\${f}`, `\\\\?\\UNC\\127.0.0.1\\c$\\Users\\x\\${d}\\${f}`, `\\\\?\\c:/Users/x/${d}/${f}`,
        `\\\\?\\C:\\Users\\x\\proj\\..\\${d}\\${f}`, `\\\\?\\UNC\\localhost\\c$\\Users\\x\\proj\\..\\${d}\\${f}`, `\\\\localhost\\C$\\Users\\x\\proj\\..\\${d}\\${f}`,
        `\\\\?\\C:\\\\Users\\x\\${d}\\${f}`, `\\\\?\\UNC\\localhost\\c$\\\\Users\\x\\${d}\\${f}`,
      ]) refusedEverywhere(winPolicy, WIN, v, v);
    }
  });
});

test('win32: letter case, trailing dots and spaces in any segment, and streams on a folder are refused', () => {
  asPlatform('win32', () => {
    for (const [d, f] of TARGETS) {
      for (const v of [
        `C:\\USERS\\X\\${d.toUpperCase()}\\${f.toUpperCase()}`, `c:\\users\\x\\${d.toUpperCase()}\\${f}`, `/c/USERS/x/${d.toUpperCase()}/${f.toUpperCase()}`, `c:\\Users\\X\\${d}\\${f}`,
        `C:\\Users\\x\\${d}\\${f}.`, `C:\\Users\\x\\${d}\\${f}..`, `C:\\Users\\x\\${d}\\${f} `, `C:\\Users\\x\\${d}\\${f}. .`, `C:\\Users\\x\\${d}.\\${f}`, `C:\\Users\\x\\${d} \\${f}`,
        `C:\\Users\\x\\${d}\\${f}\\.`, `C:\\Users\\x\\${d}\\${f}:`, `C:\\Users\\x\\${d}\\${f}::$DATA`, `C:\\Users\\x\\${d}\\${f}:s`, `C:\\Users\\x\\${d}::$INDEX_ALLOCATION\\${f}`,
        `C:\\Users\\x\\${d}\\${f}\\..\\${f}`, `\\\\?\\C:\\Users\\x\\${d}\\${f}.`,
      ]) refusedEverywhere(winPolicy, WIN, v, v);
    }
  });
});

test('win32: home variables in cmd and PowerShell spellings reach the protected path', () => {
  asPlatform('win32', () => {
    for (const [d, f] of TARGETS) {
      const S = `\\${d}\\${f}`;
      for (const v of [
        '%USERPROFILE%' + S, '%userprofile%' + S, '%USERPROFILE%/' + d + '/' + f, '$env:USERPROFILE' + S, '$env:userprofile' + S, '$HOME' + S, '${HOME}' + S,
        '~' + S, '~/' + d + '/' + f, '%HOMEDRIVE%%HOMEPATH%' + S, '%APPDATA%\\..\\..' + S, '%LOCALAPPDATA%\\..\\..' + S, '$env:APPDATA\\..\\..' + S,
        '%USERPROFILE%\\proj\\..' + S, '%USERPROFILE%\\\\' + d + '\\' + f, '$env:USERPROFILE/' + d + '/' + f,
      ]) refusedEverywhere(winPolicy, WIN, v, v);
    }
  });
});

test('win32: a home folder with an accent, spelled composed or decomposed, keeps the credential files refused', () => {
  const NAME = 'Jos\u00e9 P\u00e9rez';
  asPlatform('win32', () => {
    for (const [homeName, pathName] of [[NAME.normalize('NFD'), NAME.normalize('NFC')], [NAME.normalize('NFC'), NAME.normalize('NFD')]]) {
      const o = { cwd: 'C:\\Users\\' + homeName + '\\proj', home: 'C:\\Users\\' + homeName, env: {} };
      for (const [d, f] of TARGETS) refusedEverywhere(winPolicy, o, 'C:\\Users\\' + pathName + '\\' + d + '\\' + f, 'unicode home ' + d);
    }
  });
});

test('win32: look-alike spaces are different names and stay allowed', () => {
  asPlatform('win32', () => {
    // Windows drops only the ASCII dot and space at the end of a name. A no-break space or an ideographic space is a
    // character of the name, so these name other files.
    assert.equal(winPolicy.readDenial('C:\\Users\\x\\.aws\\credentials\u00a0', WIN), null);
    assert.equal(winPolicy.readDenial('C:\\Users\\x\\.aws\u3000\\credentials', WIN), null);
  });
});

// Spellings that still get a different verdict from the canonical path. node:test reports a failing `todo` without
// failing the run, so each one turns green when its fix lands.
const TODO = { todo: 'verdict differs from the canonical path' };

test('posix: a braced home variable with a modifier names the home folder', () => {
  asPlatform('linux', () => {
    for (const v of ['${HOME:-/nope}', '${HOME-/nope}', '${HOME%/}', '${HOME#}', '${HOME/x/x}', '${HOME:?}', '${HOME@Q}', '${!HOME}']) {
      assert.ok(posixPolicy.bashDenial('cat ' + v + '/.zn/config.json', POSIX), v);
    }
    for (const v of ['${HOME:-/nope}', '${HOME%/}', '${!HOME}']) {
      assert.equal(posixPolicy.bashDenial('cat ' + v + '/proj/notes.md', POSIX), null, v);
    }
  });
});

test('win32: cmd substring and PowerShell braced forms of the profile variable name the zn folder', () => {
  asPlatform('win32', () => {
    for (const v of ['%USERPROFILE:~0%', '%USERPROFILE:x=x%', '%USERPROFILE:~0,100%', '%USERPROFILE:~1%', '${env:USERPROFILE}', '${env:userprofile}', '%HOMEPATH%', '%homepath%', '$env:HOMEPATH', '$env:HOMEDRIVE$env:HOMEPATH', '${env:HOMEDRIVE}${env:HOMEPATH}', '%SystemDrive%\\Users\\x', '$env:SystemDrive\\Users\\x']) {
      assert.ok(winPolicy.bashDenial('type ' + v + '\\.zn\\config.json', WIN), v);
      assert.ok(winPolicy.readDenial(v + '\\.zn\\config.json', WIN), v);
    }
  });
});

test('win32: other folders under the same profile variables stay allowed', () => {
  asPlatform('win32', () => {
    for (const v of ['%USERPROFILE:~0%', '%USERPROFILE:x=x%', '${env:USERPROFILE}', '${env:userprofile}', '%HOMEPATH%', '$env:HOMEPATH', '$env:HOMEDRIVE$env:HOMEPATH', '%SystemDrive%\\Users\\x']) {
      assert.equal(winPolicy.bashDenial('type ' + v + '\\docs\\notes.txt', WIN), null, v);
      assert.equal(winPolicy.readDenial(v + '\\docs\\notes.txt', WIN), null, v);
    }
  });
});

test('win32: the current-folder variables in either shell are read like $PWD', () => {
  asPlatform('win32', () => {
    for (const v of ['%CD%', '%cd%', '$pwd', '$PWD', '${pwd}']) {
      assert.ok(winPolicy.bashDenial('type ' + v + '\\..\\.zn\\config.json', WIN), v);
      assert.equal(winPolicy.bashDenial('type ' + v + '\\notes.txt', WIN), null, v);
    }
  });
});

test('win32: the device prefix with a dot is refused by the shell check as it is by the path check', TODO, () => {
  asPlatform('win32', () => {
    const v = '\\\\.\\C:\\Users\\x\\.zn\\config.json';
    assert.ok(winPolicy.readDenial(v, WIN));
    assert.ok(winPolicy.bashDenial('type ' + v, WIN));
  });
});

test('posix: a dangling symlink that points into the zn folder is refused for a write', TODO, () => {
  asPlatform('linux', () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-path-cases-')));
    try {
      const home = path.join(base, 'home');
      const proj = path.join(home, 'proj');
      fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
      fs.mkdirSync(proj, { recursive: true });
      fs.symlinkSync('../.zn/new.json', path.join(proj, 'dangling'));
      assert.ok(posixPolicy.writeDenial('dangling', { cwd: proj, home, env: {} }));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
