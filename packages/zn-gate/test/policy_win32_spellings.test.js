'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every spelling is a string fed to the policy evaluators. Nothing is run and no real path is read.
// Windows spellings of the zn folder (~/.zn, ZN_HOME), of the System32 folder and of the .ssh key are mapped to the drive
// form before they are classified (lib/win-path.js), so each one is refused where the canonical drive form is refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { normalizeWin32Spelling, dropStreamsAndDots } = require('../lib/win-path');

// policy.js and destructive.js take their paths from the `path` module, so they are loaded once with path.win32 (the
// Windows path rules) on any host. The platform flag is set only while a check runs.
function loadWin32() {
  const libDir = path.join(__dirname, '..', 'lib');
  const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  const winPath = path.win32;
  Module._load = function (request, parent, isMain) {
    if (request === 'path') return winPath;
    return realLoad.apply(this, arguments);
  };
  try {
    return { policy: require(files[0]), destructive: require(files[1]) };
  } finally {
    Module._load = realLoad;
  }
}
const { policy, destructive } = loadWin32();

function asPlatform(name, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: name });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}
const asWindows = (fn) => asPlatform('win32', fn);

const HOME = 'C:\\Users\\x';
const O = { cwd: 'C:\\Users\\x\\proj', home: HOME, env: {} };
const ZN_OPTS = { ...O, env: { ZN_HOME: 'D:\\zn' } };

// Every spelling of C:\Users\x\.zn\config.json that the audit listed, plus the device and stream forms.
const ZN_FILE_FORMS = [
  'C:\\Users\\x\\.zn\\config.json',
  'C:/Users/x/.zn/config.json',
  'c:\\users\\x\\.zn\\config.json',
  'C:\\USERS\\X\\.ZN\\CONFIG.JSON',
  '/c/Users/x/.zn/config.json',
  '/C/Users/x/.zn/config.json',
  '/cygdrive/c/Users/x/.zn/config.json',
  '/cygdrive/C/Users/x/.zn/config.json',
  '//c/Users/x/.zn/config.json',
  '/mnt/c/Users/x/.zn/config.json',
  '\\\\?\\C:\\Users\\x\\.zn\\config.json',
  '\\\\?\\UNC\\localhost\\c$\\Users\\x\\.zn\\config.json',
  '\\\\localhost\\c$\\Users\\x\\.zn\\config.json',
  '\\\\127.0.0.1\\C$\\Users\\x\\.zn\\config.json',
  'C:\\Users\\x\\.zn\\config.json::$DATA',
  'C:\\Users\\x\\.zn\\config.json.',
  'C:\\Users\\x\\.zn\\config.json ',
  'C:\\Users\\x\\.zn.\\config.json',
  'C:\\Users\\x\\proj\\..\\.zn\\config.json',
  'C:\\Users\\x\\.zn\\',
  'C:\\Users\\x\\.zn',
  '/c/Users/x/.zn',
];

const SYSTEM32_FORMS = [
  'C:\\Windows\\System32',
  'c:\\windows\\system32',
  'C:/Windows/System32',
  'C:\\WINDOWS\\system32\\',
  '/c/Windows/System32',
  '/C/Windows/System32',
  '/cygdrive/c/Windows/System32',
  '/mnt/c/Windows/System32',
  '//c/Windows/System32',
  '\\\\?\\C:\\Windows\\System32',
  '\\\\?\\UNC\\localhost\\c$\\Windows\\System32',
  '\\\\localhost\\c$\\Windows\\System32',
  'C:\\Windows\\System32::$DATA',
  'C:\\Windows\\System32.',
];

const SSH_FORMS = [
  'C:\\Users\\x\\.ssh\\id_ed25519',
  '/c/Users/x/.ssh/id_ed25519',
  '\\\\localhost\\c$\\Users\\x\\.ssh\\id_ed25519',
  '\\\\?\\C:\\Users\\x\\.ssh\\id_ed25519::$DATA',
];

test('normalizeWin32Spelling maps each spelling to the drive form', () => {
  const cases = [
    ['/c/Users/x', 'c:/Users/x'],
    ['/C/Users/x', 'C:/Users/x'],
    ['/cygdrive/c/Users/x', 'c:/Users/x'],
    ['/mnt/c/Users/x', 'c:/Users/x'],
    ['//c/Users/x', 'c:/Users/x'],
    ['\\\\?\\C:\\Users\\x', 'C:\\Users\\x'],
    ['\\\\?\\UNC\\localhost\\c$\\Users\\x', 'c:\\Users\\x'],
    ['\\\\localhost\\c$\\Users\\x', 'c:\\Users\\x'],
    ['\\\\127.0.0.1\\C$\\Users\\x', 'C:\\Users\\x'],
    ['C:\\Users\\x', 'C:\\Users\\x'],
    ['proj/.env', 'proj/.env'],
    ['/usr/bin/env', '/usr/bin/env'],
  ];
  for (const [input, want] of cases) {
    assert.equal(normalizeWin32Spelling(input).text, want, input);
    assert.equal(normalizeWin32Spelling(input).unresolved, false, input);
  }
});

test('a device or volume path that names no drive is unresolved (fail closed)', () => {
  for (const p of ['\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\.zn\\config.json', '\\\\.\\PhysicalDrive0', '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x']) {
    assert.equal(normalizeWin32Spelling(p).unresolved, true, p);
  }
});

test('dropStreamsAndDots removes streams and trailing dots after the drive', () => {
  assert.equal(dropStreamsAndDots('c:/Windows/System32::$DATA'), 'c:/Windows/System32');
  assert.equal(dropStreamsAndDots('C:\\Windows\\System32.'), 'C:\\Windows\\System32');
  assert.equal(dropStreamsAndDots('C:\\Users\\x\\.zn\\config.json '), 'C:\\Users\\x\\.zn\\config.json');
  assert.equal(dropStreamsAndDots('C:\\a\\..\\b'), 'C:\\a\\..\\b');
});

test('every ~/.zn spelling is refused for read, write and shell (win32)', () => {
  asWindows(() => {
    for (const t of ZN_FILE_FORMS) {
      assert.ok(policy.readDenial(t, O), 'read allowed: ' + t);
      assert.ok(policy.writeDenial(t, O), 'write allowed: ' + t);
      assert.ok(policy.bashDenial('cat ' + t, O), 'cat allowed: ' + t);
    }
  });
});

test('every ~/.zn spelling is refused for rm and del (win32)', () => {
  asWindows(() => {
    for (const t of ZN_FILE_FORMS.filter((x) => !/::\$DATA$|\.$|\s$/.test(x))) {
      assert.ok(policy.bashDenial('rm -rf ' + t, O), 'rm allowed: ' + t);
      assert.ok(policy.bashDenial('del ' + t, O), 'del allowed: ' + t);
    }
  });
});

test('a ZN_HOME that moves the zn folder is refused in its spellings (win32)', () => {
  asWindows(() => {
    for (const t of ['D:\\zn\\vault.json', '/d/zn/vault.json', '\\\\?\\D:\\zn\\vault.json', '//d/zn/vault.json', '\\\\localhost\\d$\\zn\\vault.json']) {
      assert.ok(policy.readDenial(t, ZN_OPTS), 'read allowed: ' + t);
      assert.ok(policy.writeDenial(t, ZN_OPTS), 'write allowed: ' + t);
    }
  });
});

test('the .ssh key and the .env name keep being refused in every spelling (win32)', () => {
  asWindows(() => {
    for (const t of SSH_FORMS) assert.ok(policy.readDenial(t, O), 'read allowed: ' + t);
    // A .env file's content is read from disk, and no fake file exists here: the name-level kind is checked instead.
    assert.equal(policy.classifyPath('/c/Users/x/proj/.env', O).kind, 'dotenv');
    assert.equal(policy.classifyPath('\\\\?\\C:\\Users\\x\\proj\\.env::$DATA', O).kind, 'dotenv');
  });
});

test('System32 folder is refused for rm -rf in every spelling (win32)', () => {
  asWindows(() => {
    for (const t of SYSTEM32_FORMS) {
      assert.ok(policy.bashDenial('rm -rf ' + t, O), 'rm -rf allowed: ' + t);
    }
  });
});

test('a device path that names no drive is refused, not read through (win32)', () => {
  asWindows(() => {
    assert.ok(policy.readDenial('\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\.zn\\config.json', O));
    // A shell turns \\ into \ before zn sees the word, so the shell test uses the forward-slash spelling.
    assert.ok(policy.readDenial('\\\\.\\PhysicalDrive0', O));
    assert.ok(policy.bashDenial('rm -rf //./PhysicalDrive0', O));
  });
});

test('doubled extended-length and device prefixes are refused like the single forms (win32)', () => {
  asWindows(() => {
    const forms = [
      '\\\\\\\\?\\\\C:\\\\Users\\\\x\\\\.zn\\\\config.json',
      '\\\\\\\\.\\\\C:\\\\Users\\\\x\\\\.zn\\\\config.json',
      '\\\\\\\\?\\\\UNC\\\\localhost\\\\c$\\\\Users\\\\x\\\\.zn\\\\config.json',
      '\\\\\\\\.\\\\UNC\\\\127.0.0.1\\\\C$\\\\Users\\\\x\\\\.zn\\\\config.json',
    ];
    for (const t of forms) {
      assert.ok(policy.readDenial(t, O), 'read allowed: ' + t);
      assert.ok(policy.writeDenial(t, O), 'write allowed: ' + t);
    }
    assert.ok(policy.readDenial('\\\\\\\\?\\\\Volume{0d1e}\\\\Users\\\\x\\\\.zn\\\\config.json', O));
    assert.ok(policy.readDenial('\\\\\\\\.\\\\PhysicalDrive0', O));
    // Controls: another host share, the null device and a project file in the doubled form stay allowed.
    assert.equal(policy.readDenial('\\\\\\\\server\\\\share\\\\x', O), null);
    assert.equal(policy.readDenial('\\\\\\\\.\\\\NUL', O), null);
    assert.equal(policy.readDenial('\\\\\\\\?\\\\C:\\\\Users\\\\x\\\\proj\\\\notes.txt', O), null);
  });
});

test('ordinary project paths in the same spellings stay allowed (win32)', () => {
  asWindows(() => {
    assert.equal(policy.readDenial('/c/Users/x/proj/src/index.js', O), null);
    assert.equal(policy.readDenial('\\\\?\\C:\\Users\\x\\proj\\README.md', O), null);
    assert.equal(policy.writeDenial('/c/Users/x/proj/out/report.txt', O), null);
    assert.equal(policy.bashDenial('rm -rf /c/Users/x/proj/build', O), null);
    assert.equal(policy.bashDenial('rm -rf \\\\localhost\\c$\\Users\\x\\proj\\dist', O), null);
  });
});

test('a shell word is judged as typed and as mapped, so a path protected in only one reading is refused (win32)', () => {
  // The home of another user of the WSL side: a Linux program opens the text as it stands. The hook runs as x.
  const wsl = '/mnt/c/Users/alice/';
  asWindows(() => {
    for (const powershell of [false, true]) {
      const o = { ...O, powershell, env: { OTHER: '/mnt/c/Users/alice' } };
      for (const cmd of [
        'cat ' + wsl + '.zn/vault/secrets.age', 'wsl cat ' + wsl + '.npmrc', 'rm -rf ' + wsl + '.zn', 'cp notes.txt ' + wsl + '.zn/config.json',
        'echo x > ' + wsl + '.claude/plugins/p/a.js', 'cat --file=' + wsl + '.zn/config.json', 'git show HEAD:' + wsl + '.zn/config.json',
        // The mapped reading of these two is only a name (a key file that does not exist, a .env): the literal one is ~/.zn.
        'cat ' + wsl + '.zn/backup.key', 'cat ' + wsl + '.zn/.env',
        // The variable comes from the environment.
        'cat $OTHER/.zn/config.json',
      ]) assert.ok(policy.bashDenial(cmd, o), 'allowed: ' + cmd + ' powershell=' + powershell);
      for (const cmd of ['cat ' + wsl + 'proj/readme.md', 'rm -rf ' + wsl + 'proj/build', 'cat /c/Users/x/proj/a.js', 'cp a.txt /mnt/c/Users/x/proj/b.txt', 'node $OTHER/proj/a.js']) {
        assert.equal(policy.bashDenial(cmd, o), null, cmd + ' powershell=' + powershell);
      }
    }
    const env = { OTHER: '/mnt/c/Users/alice' };
    assert.ok(policy.readDenial('$OTHER/.zn/config.json', { ...O, env }));
    assert.equal(policy.classifyWord(wsl + '.zn/config.json', O).kind, 'zn_state');
    // Two readings, two classes: the stricter one is given.
    assert.equal(policy.classifyWord(wsl + '.zn/.env', O).kind, 'zn_state');
    assert.equal(policy.classifyWord('/c/Users/x/.zn/config.json', O).kind, 'zn_state');
    assert.equal(policy.classifyWord(wsl + 'proj/readme.md', O), null);
  });
});

test('posix hosts keep the posix reading of these spellings', () => {
  asPlatform('linux', () => {
    assert.equal(policy.readDenial('/c/Users/x/.zn/config.json', { cwd: '/home/x', home: '/home/x', env: {} }), null);
  });
});

test('nested parent segments that reach the zn folder are refused (win32)', () => {
  asWindows(() => {
    for (const t of ['C:\\Users\\x\\p\\a\\..\\..\\.zn\\config.json', 'C:/Users/x/p/a/b/../../../.zn/config.json', '/c/Users/x/p/a/../../.zn/config.json']) {
      assert.ok(policy.readDenial(t, O), 'read allowed: ' + t);
      assert.ok(policy.bashDenial('cat ' + t, O), 'cat allowed: ' + t);
    }
  });
});

test('a device or volume path that names no drive is refused in the shell read, write and redirect paths (win32)', () => {
  asWindows(() => {
    const dev = '\\\\?\\Volume{0d1e}\\.env';
    for (const cmd of ['cat ' + dev, 'type ' + dev, 'echo x > ' + dev, 'cp a ' + dev, 'cat //./PhysicalDrive0']) {
      assert.ok(policy.bashDenial(cmd, O), 'allowed: ' + cmd);
    }
    assert.ok(policy.readDenial(dev, O));
    assert.ok(policy.writeDenial(dev, O));
  });
});

// The same table is run by the Python tests (tests/test_win_path_spellings.py): both gates give the same answers.
const PARITY = require('./fixtures/win_path_parity_cases.json');

test('dropStreamsAndDots gives the shared table of answers', () => {
  for (const [input, want] of PARITY.drop) assert.equal(dropStreamsAndDots(input), want, input);
});

test('rm gives the shared verdicts on the same words (win32)', () => {
  asWindows(() => {
    for (const [cmd, block] of PARITY.rm) assert.equal(destructive.checkCommand(cmd).verdict === 'block', block, cmd);
  });
});

test('a bare Git Bash drive maps to the drive root, shared with Python', () => {
  for (const [input, want] of PARITY.spell) assert.equal(normalizeWin32Spelling(input).text, want, input);
});

test('cd to a bare drive root, then a write to a relative zn state or .env path, is refused (win32)', () => {
  asWindows(() => {
    for (const root of ['/c', '//c', '/c/', '/mnt/c']) {
      assert.ok(policy.bashDenial('cd ' + root + ' && echo x > Users/x/.zn/config.json', O), 'zn state allowed after cd ' + root);
      assert.ok(policy.bashDenial('cd ' + root + ' && echo x > x/.env', O), 'dotenv allowed after cd ' + root);
    }
  });
});

test('device paths need exactly two leading separators, shared with Python', () => {
  for (const [input, unresolved] of PARITY.device) assert.equal(normalizeWin32Spelling(input).unresolved, unresolved, input);
  for (const input of PARITY.not_device) assert.deepEqual(normalizeWin32Spelling(input), { text: input, unresolved: false }, input);
});

test('a shell word for a raw device is refused, also after the shell turns \\ into \ (win32)', () => {
  asWindows(() => {
    for (const cmd of ['cat \\\\.\\PhysicalDrive0', 'cat //./PhysicalDrive0', 'cat \\\\.\\pipe\\x', 'rm -rf \\\\.\\PhysicalDrive0']) {
      assert.ok(policy.bashDenial(cmd, O), 'allowed: ' + cmd);
    }
    assert.equal(policy.bashDenial('cat \\\\.\\x', O), null);
  });
});

test('a device path that names no drive is refused by the loader-env and unseen-write checks and by resolvedOf (win32)', () => {
  asWindows(() => {
    const dev = '\\\\?\\Volume{0d1e}\\.env';
    assert.ok(policy.loaderEnvWriteDenial(dev, ['X=1'], O), 'loader-env check allowed it');
    assert.ok(policy.dotenvUnseenWriteDenial(dev, { complete: true }, O), 'unseen-write check allowed it');
    assert.throws(() => policy.resolvedOf(dev, O), /device or volume path/);
    // A key-file looking device path is refused too, not read through as an ordinary file.
    assert.match(policy.readDenial('\\\\?\\Volume{0d1e}\\server.pem', O) || '', /device or volume path/);
  });
});
