'use strict';
/**
 * Vault project key per platform: on macOS the key ignores letter case and NFC/NFD spelling (the file
 * system does), and a token map saved under the old key is moved to the new one. Linux and Windows keys
 * are unchanged. The platform is stubbed; no real macOS is involved. Values are fake.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const store = require('../lib/vault/store');

const REAL = Object.getOwnPropertyDescriptor(process, 'platform');
function withPlatform(name, fn) {
  Object.defineProperty(process, 'platform', { value: name, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', REAL); }
}
function tmpHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'znpk-'));
  fs.mkdirSync(path.join(home, 'vault'), { recursive: true, mode: 0o700 });
  return { home };
}
function silenceStderr(fn) {
  const orig = process.stderr.write;
  const lines = [];
  process.stderr.write = (s) => { lines.push(String(s)); return true; };
  try { return { result: fn(), lines }; } finally { process.stderr.write = orig; }
}

const NFC = '/Users/Jos\u00e9/App';
const NFD = '/Users/Jose\u0301/App';

test('darwin: case variants and NFC/NFD variants give one key', () => {
  withPlatform('darwin', () => {
    const k = store.projectKey(NFC);
    assert.strictEqual(store.projectKey('/users/jos\u00e9/app'), k);
    assert.strictEqual(store.projectKey(NFD), k);
    assert.strictEqual(store.projectKey(NFD.toUpperCase()), k);
    assert.strictEqual(store.projectKey(NFC + '/'), k);
    assert.notStrictEqual(store.projectKey('/Users/Jos\u00e9/App2'), k);
  });
});

test('darwin: project ids that are not paths are kept as given', () => {
  withPlatform('darwin', () => {
    assert.notStrictEqual(store.projectKey('Project-A'), store.projectKey('project-a'));
    assert.strictEqual(store.legacyProjectKey('Project-A'), store.projectKey('Project-A'));
  });
});

test('darwin: the legacy key is the old unfolded one', () => {
  withPlatform('linux', () => {
    const oldKey = store.projectKey('/Users/Bob/App');
    withPlatform('darwin', () => {
      assert.strictEqual(store.legacyProjectKey('/Users/Bob/App'), oldKey);
      assert.notStrictEqual(store.projectKey('/Users/Bob/App'), oldKey);
    });
  });
});

test('linux: keys are unchanged (case and NFC/NFD stay distinct, legacy key equals key)', () => {
  withPlatform('linux', () => {
    assert.notStrictEqual(store.projectKey('/Users/Bob/App'), store.projectKey('/users/bob/app'));
    assert.notStrictEqual(store.projectKey(NFC), store.projectKey(NFD));
    assert.strictEqual(store.legacyProjectKey(NFD), store.projectKey(NFD));
    assert.strictEqual(store.normalizeProject('/Users/Bob/App/'), path.resolve('/Users/Bob/App'));
  });
});

test('win32: keys are unchanged (lowercased, no NFC, legacy key equals key)', () => {
  withPlatform('win32', () => {
    assert.strictEqual(store.normalizeProject('/Work/App'), store.normalizeProject('/work/app'));
    assert.strictEqual(store.legacyProjectKey('/Work/App'), store.projectKey('/Work/App'));
    assert.strictEqual(store.legacyProjectKey('/Work/Jos\u00e9'), store.projectKey('/Work/Jos\u00e9'));
    assert.notStrictEqual(store.projectKey('/Work/Jos\u00e9'), store.projectKey('/Work/Jose\u0301'));
  });
  // The Windows key must match what an older version computed (computed here without the code under test).
  withPlatform('win32', () => {
    const crypto = require('crypto');
    const expected = crypto.createHash('sha256').update('zn-project-v1\0' + '/work/app'.toLowerCase()).digest('hex').slice(0, 32);
    assert.strictEqual(store.projectKey('/Work/App'), expected);
  });
});

test('migration: a map under the old key moves to the new key, data intact, old file gone', () => {
  const opts = tmpHome();
  withPlatform('darwin', () => {
    const project = '/Users/Bob/App';
    const oldFile = store.legacyProjectFile(project, opts);
    const newFile = store.projectFile(project, opts);
    assert.notStrictEqual(oldFile, newFile);
    fs.writeFileSync(oldFile, 'old-map-bytes', { mode: 0o600 });
    assert.strictEqual(store.migrateLegacyProject(project, opts), 'migrated');
    assert.strictEqual(fs.readFileSync(newFile, 'utf8'), 'old-map-bytes');
    assert.ok(!fs.existsSync(oldFile));
    if (process.platform !== "win32") assert.strictEqual(fs.statSync(newFile).mode & 0o777, 0o600);
    // A second call has nothing to do.
    assert.strictEqual(store.migrateLegacyProject(project, opts), 'none');
    // Only the one file is left in the vault folder.
    assert.deepStrictEqual(fs.readdirSync(opts.home + '/vault'), [path.basename(newFile)]);
  });
});

test('migration: both files exist, the new one is kept, the old is untouched, one notice', () => {
  const opts = tmpHome();
  withPlatform('darwin', () => {
    const project = '/Users/Bob/App';
    const oldFile = store.legacyProjectFile(project, opts);
    const newFile = store.projectFile(project, opts);
    fs.writeFileSync(oldFile, 'old-map', { mode: 0o600 });
    fs.writeFileSync(newFile, 'new-map', { mode: 0o600 });
    const { result, lines } = silenceStderr(() => store.migrateLegacyProject(project, opts));
    assert.strictEqual(result, 'both');
    assert.strictEqual(fs.readFileSync(newFile, 'utf8'), 'new-map');
    assert.strictEqual(fs.readFileSync(oldFile, 'utf8'), 'old-map');
    assert.strictEqual(lines.length, 1);
    assert.ok(lines[0].endsWith('\n') && lines[0].trim().split('\n').length === 1);
  });
});

test('migration: nothing to move when neither file exists, and no-op on linux and win32', () => {
  const opts = tmpHome();
  withPlatform('darwin', () => assert.strictEqual(store.migrateLegacyProject('/Users/Bob/App', opts), 'none'));
  for (const plat of ['linux', 'win32']) {
    withPlatform(plat, () => {
      const project = plat === 'win32' ? '/Work/App' : '/Users/Bob/App';
      fs.writeFileSync(store.projectFile(project, opts), 'map', { mode: 0o600 });
      assert.strictEqual(store.migrateLegacyProject(project, opts), 'none');
      assert.strictEqual(fs.readFileSync(store.projectFile(project, opts), 'utf8'), 'map');
    });
  }
});

test('forget removes the map under the new and the old key', () => {
  const opts = tmpHome();
  withPlatform('darwin', () => {
    const project = '/Users/Bob/App';
    fs.writeFileSync(store.legacyProjectFile(project, opts), 'a', { mode: 0o600 });
    fs.writeFileSync(store.projectFile(project, opts), 'b', { mode: 0o600 });
    assert.strictEqual(store.forgetProject(project, opts), true);
    assert.deepStrictEqual(fs.readdirSync(opts.home + '/vault'), []);
    assert.strictEqual(store.forgetProject(project, opts), false);
  });
});

