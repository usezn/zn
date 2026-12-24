'use strict';

process.env.ZN_STATS = 'off';

// A .env reached through a Windows spelling (C:\x, C:/x, /c/x, //c/x, relative) is judged by its content the same way as the
// drive form. Fixtures are fake (AWS documentation values, placeholder names) and live in a throwaway folder under the
// temp folder that is removed afterwards, never in ~/.zn. A drive path is mapped to that folder by a test-only fs shim.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// policy.js reads its paths from the `path` module: it is loaded once with path.win32 (the Windows rules) on any host.
function loadWin32() {
  const file = path.join(__dirname, '..', 'lib', 'hooks', 'policy.js');
  delete require.cache[require.resolve(file)];
  const realLoad = Module._load;
  const winPath = path.win32;
  Module._load = function (request, parent, isMain) {
    if (request === 'path') return winPath;
    return realLoad.apply(this, arguments);
  };
  try {
    return require(file);
  } finally {
    Module._load = realLoad;
  }
}
const policy = loadWin32();

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

// Every drive-letter path is mapped to root/<drive>/... on this host, so no test touches the real filesystem. The only paths left
// alone are the ones the host itself needs to run (the repository, the temp folder and the Node folder, which differ from the
// synthetic fixtures), and only when the host really is Windows: there a fixture on the same drive must not be confused with them.
const DRIVE_RE = /^[A-Za-z]:[\\/]/;
const REAL_WINDOWS_HOST = process.platform === 'win32';
const HOST_PREFIXES = [path.join(__dirname, '..'), os.tmpdir(), path.dirname(process.execPath)].map((d) => path.resolve(d).toLowerCase());
let root = null;
const originals = {};
function isHostPath(p) {
  if (!REAL_WINDOWS_HOST) return false;
  const low = path.resolve(p).toLowerCase();
  return HOST_PREFIXES.some((d) => low === d || low.startsWith(d + path.sep));
}
function mapPath(p) {
  if (typeof p !== 'string' || !DRIVE_RE.test(p)) return p;
  if (root && p.startsWith(root)) return p;
  if (isHostPath(p)) return p;
  return path.join(root, p[0].toUpperCase(), p.slice(3).replace(/\\/g, '/'));
}
function shim(name) {
  originals[name] = fs[name];
  fs[name] = function (p, ...rest) { return originals[name].call(fs, mapPath(p), ...rest); };
}

test.before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-dotenv-'));
  const put = (rel, text) => {
    const full = path.join(root, 'C', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  put('x/.env', 'API_KEY=abc\n');            // a short value under a secret name: plain secret, read refused
  put('clean/.env', 'PORT=8080\nDEBUG=1\n'); // no plain secret: allowed
  put('lit/.env', 'PORT=1\n');              // C:\lit\.env: clean (the Git Bash reading of /c/lit/.env)
  put('c/lit/.env', 'API_KEY=abc\n');       // C:\c\lit\.env: what a native tool opens for /c/lit/.env
  put('proj/x/.env', 'API_KEY=abc\n');       // reached from cwd C:\proj as x\.env
  // A fake key file: the header is built from parts so the fixture carries no literal key marker.
  put('keys/server.pem', '-----BEGIN ' + 'PRIVATE KEY-----\nFAKEFAKEFAKE\n-----END ' + 'PRIVATE KEY-----\n');
  // /c/lit/server.pem: a certificate for Git Bash (C:\lit), a private key for a native tool (C:\c\lit).
  const cert = '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n';
  put('lit/server.pem', cert);
  put('c/lit/server.pem', '-----BEGIN ' + 'PRIVATE KEY-----\nFAKEFAKEFAKE\n-----END ' + 'PRIVATE KEY-----\n');
  put('clean/server.pem', cert);
  put('c/clean/server.pem', cert);
  for (const name of ['existsSync', 'realpathSync', 'statSync', 'openSync', 'readdirSync']) shim(name);
});

test.after(() => {
  for (const name of Object.keys(originals)) fs[name] = originals[name];
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

const ROOT_CWD = { cwd: 'C:\\', home: 'C:\\Users\\x', env: {} };
const PROJ_CWD = { cwd: 'C:\\proj', home: 'C:\\Users\\x', env: {} };

const SECRET_SPELLINGS = ['C:\\x\\.env', 'C:/x/.env', 'c:\\x\\.env', '/c/x/.env', '//c/x/.env', 'x\\.env', 'x/.env', '.\\x\\.env'];
const CLEAN_SPELLINGS = ['C:\\clean\\.env', 'C:/clean/.env', '/c/clean/.env', '//c/clean/.env', 'clean/.env'];

test('Read: a .env with a plain secret is refused under every Windows spelling', () => {
  asWindows(() => {
    for (const s of SECRET_SPELLINGS) {
      const msg = policy.readDenial(s, ROOT_CWD);
      assert.match(msg || '', /holds plain-text secrets/, s);
    }
    for (const s of ['/c/x/.env', '//c/x/.env']) {
      assert.match(policy.readDenial(s, PROJ_CWD) || '', /holds plain-text secrets/, s + ' from C:\\proj');
    }
    assert.match(policy.readDenial('x\\.env', PROJ_CWD) || '', /holds plain-text secrets/, 'relative from C:\\proj');
  });
});

test('Read: a .env without a plain secret is allowed under every Windows spelling', () => {
  asWindows(() => {
    for (const s of CLEAN_SPELLINGS) assert.equal(policy.readDenial(s, ROOT_CWD), null, s);
  });
});

test('Bash and PowerShell: cat, type and Get-Content of a secret .env are refused under every spelling', () => {
  asWindows(() => {
    for (const s of SECRET_SPELLINGS) {
      assert.ok(policy.bashDenial('cat ' + s, ROOT_CWD), 'cat ' + s);
      assert.ok(policy.bashDenial('Get-Content ' + s, { ...ROOT_CWD, powershell: true }), 'Get-Content ' + s);
    }
    assert.ok(policy.bashDenial('type C:\\x\\.env', ROOT_CWD), 'type C:\\x\\.env');
  });
});

test('Bash: a cd to a Windows spelling followed by a relative .env read is refused', () => {
  asWindows(() => {
    for (const cmd of ['cd C:/x && cat .env', 'cd /c/x && cat .env', 'cd //c/x && type .env', 'cd /c/x && Get-Content .env']) {
      const ps = /Get-Content/.test(cmd);
      assert.ok(policy.bashDenial(cmd, { ...ROOT_CWD, powershell: ps }), cmd);
    }
  });
});

test('Bash: a cd to a clean folder under a Windows spelling is allowed', () => {
  asWindows(() => {
    assert.equal(policy.bashDenial('cd /c/clean && cat .env', ROOT_CWD), null);
    assert.equal(policy.bashDenial('cat /c/clean/.env', ROOT_CWD), null);
  });
});

test('a key file glob under a Windows spelling is judged by the keys it holds', () => {
  asWindows(() => {
    for (const s of ['C:/keys/*.pem', '/c/keys/*.pem', '//c/keys/*.pem']) {
      assert.ok(policy.readDenial(s, ROOT_CWD), s);
    }
  });
});

test('a device path that names no drive is refused, not skipped (Read and cd)', () => {
  asWindows(() => {
    const dev = '\\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\.env';
    assert.ok(policy.readDenial(dev, ROOT_CWD), 'read ' + dev);
    assert.ok(policy.bashDenial('cd \\\\?\\Volume{0d1e2f3a-1111-2222-3333-444455556666}\\ && cat .env', ROOT_CWD), 'cd device');
  });
});

test('Read tool: /c/x/.env is judged under both readings, so a secret in either file is refused', () => {
  asWindows(() => {
    // Mapped reading C:\lit\.env is clean, literal reading C:\c\lit\.env holds a secret: refused.
    assert.match(policy.readDenial('/c/lit/.env', ROOT_CWD) || '', /holds plain-text secrets/);
    // Mapped reading C:\x\.env holds a secret, literal C:\c\x\.env does not exist: refused.
    assert.match(policy.readDenial('/c/x/.env', ROOT_CWD) || '', /holds plain-text secrets/);
    // Neither reading holds one: allowed.
    assert.equal(policy.readDenial('/c/nowhere/.env', ROOT_CWD), null);
  });
});

test('shell: a key file or a .env is read under both readings, so a secret in either file is refused', () => {
  asWindows(() => {
    for (const powershell of [false, true]) {
      const o = { ...ROOT_CWD, env: { D: '/c/lit', CLEAN: '/c/clean' }, powershell };
      for (const cmd of [
        'cat /c/lit/server.pem', 'cat --file=/c/lit/server.pem', 'cat /c/lit/*.pem', 'cat $D/server.pem', 'cat /c/keys/server.pem',
        'cat /c/lit/.env', 'cat $D/.env', 'cat /c/x/.env',
      ]) assert.ok(policy.bashDenial(cmd, o), 'allowed: ' + cmd + ' powershell=' + powershell);
      for (const cmd of ['cat /c/clean/server.pem', 'cat /c/clean/*.pem', 'cat $CLEAN/server.pem', 'cat /c/clean/.env', 'cat /c/nowhere/server.pem']) {
        assert.equal(policy.bashDenial(cmd, o), null, cmd + ' powershell=' + powershell);
      }
    }
  });
});

test('cd to a Windows spelling: both the mapped and the literal folder are checked, in bash and PowerShell', () => {
  asWindows(() => {
    for (const powershell of [false, true]) {
      const o = { ...ROOT_CWD, powershell };
      const cat = powershell ? 'Get-Content .env' : 'cat .env';
      const sep = powershell ? '; ' : ' && ';
      // The secret is only in C:\c\lit\.env (what PowerShell and cmd enter for /c/lit); C:\lit\.env is clean.
      assert.ok(policy.bashDenial('cd /c/lit' + sep + cat, o), 'literal-only secret, powershell=' + powershell);
      // The secret is only in C:\x\.env (what Git Bash enters); C:\c\x\.env does not exist.
      assert.ok(policy.bashDenial('cd /c/x' + sep + cat, o), 'mapped-only secret, powershell=' + powershell);
      // Neither folder holds a secret.
      assert.equal(policy.bashDenial('cd /c/clean' + sep + cat, o), null, 'clean, powershell=' + powershell);
    }
  });
});
