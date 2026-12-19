'use strict';

// The Windows tools the checkpoint code starts (whoami.exe, icacls.exe) come from the kernel's system folder
// (lib/exe.js systemRootDir). SystemRoot, SYSTEMROOT and windir are environment variables that a project's settings
// can set, so a fake value in any of them must change nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ck = require('../lib/evidence_checkpoints');
const { systemRootDir } = require('../lib/exe');
const { tempDir } = require('./helpers/tmp');

const FAKE_ROOTS = ['C:\\fake-root', '\\\\server.invalid\\share\\Windows', '\\\\server.invalid\\share'];
const ENV_NAMES = ['SystemRoot', 'SYSTEMROOT', 'windir'];

// Sets the three variables to `value` while fn runs, then restores them (on Windows the names are one variable).
function withSystemRootEnv(value, fn) {
  const saved = ENV_NAMES.map((k) => [k, process.env[k]]);
  try {
    for (const k of ENV_NAMES) process.env[k] = value;
    return fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('systemRootDir: never a fake SystemRoot, SYSTEMROOT or windir; null off Windows', () => {
  for (const fake of FAKE_ROOTS) {
    withSystemRootEnv(fake, () => {
      const root = systemRootDir();
      if (process.platform !== 'win32') {
        assert.equal(root, null);
        return;
      }
      assert.match(root, /^[A-Za-z]:\\/);
      assert.ok(!root.toLowerCase().includes(fake.toLowerCase()), root);
    });
  }
});

test('windows tools: whoami.exe and icacls.exe are resolved from the kernel folder, not the environment', (t) => {
  t.after(() => ck._resetWindowsAclTestHooks());
  for (const fake of FAKE_ROOTS) {
    withSystemRootEnv(fake, () => {
      ck._setWindowsAclTestHooks({ systemRoot: () => 'C:\\Windows' });
      assert.equal(ck._windowsSystemTool('whoami.exe'), 'C:\\Windows\\System32\\whoami.exe');
      assert.equal(ck._windowsSystemTool('icacls.exe'), 'C:\\Windows\\System32\\icacls.exe');
    });
  }
});

test('windows tools: with no kernel folder the tool is refused, never taken from the environment', (t) => {
  t.after(() => ck._resetWindowsAclTestHooks());
  for (const fake of FAKE_ROOTS) {
    withSystemRootEnv(fake, () => {
      ck._setWindowsAclTestHooks({ systemRoot: () => null });
      assert.throws(() => ck._windowsSystemTool('whoami.exe'), /system folder could not be found/);
      ck._resetWindowsAclTestHooks();
      const kernel = systemRootDir();
      if (kernel === null) {
        assert.throws(() => ck._windowsSystemTool('whoami.exe'), /system folder could not be found/);
      } else {
        assert.equal(ck._windowsSystemTool('whoami.exe'), path.win32.join(kernel, 'System32', 'whoami.exe'));
      }
    });
  }
});

test('key ACL check: a fake SystemRoot does not change which whoami.exe is started',
  { skip: process.platform === 'win32' ? 'the tool path is only visible in the error off Windows' : false },
  (t) => {
    const dir = tempDir(t, 'b-systemroot-');
    const file = path.join(dir, 'key.pem');
    fs.writeFileSync(file, 'not a key', { mode: 0o600 });
    t.after(() => ck._resetWindowsAclTestHooks());
    // Only the SID lookup runs a tool here: the ACL text is supplied, so the message names the tool path that was used.
    ck._setWindowsAclTestHooks({
      platform: 'win32',
      systemRoot: () => 'C:\\Windows',
      readSddl: () => 'O:SYG:SYD:PAI(A;;FA;;;SY)',
    });
    for (const fake of FAKE_ROOTS) {
      withSystemRootEnv(fake, () => {
        let message = '';
        try {
          ck.assertOwnerOnlyAccess(file);
        } catch (e) {
          message = e.message;
        }
        assert.ok(message.includes('C:\\Windows\\System32\\whoami.exe'), message);
        assert.ok(!message.includes('fake-root') && !message.includes('server.invalid'), message);
      });
    }
  });
