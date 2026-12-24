'use strict';
/**
 * The vault project key against the real file system of the machine that runs the test, with no stubbed platform: two
 * spellings that open the same folder must give the same key. Values are fake and the folders are temporary.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const store = require('../lib/vault/store');

const NAME = 'Caf\u00e9-App';
const SPELLINGS = { case: NAME.toLowerCase(), upper: NAME.toUpperCase(), nfd: NAME.normalize('NFD'), 'nfd and case': NAME.normalize('NFD').toLowerCase() };

function sameFolder(a, b) {
  const [x, y] = [a, b].map((p) => fs.statSync(p, { bigint: true, throwIfNoEntry: false }));
  return Boolean(x && y && x.dev === y.dev && x.ino === y.ino);
}

test('spellings that open the same folder on this volume give one project key', (t) => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'znvol-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const folder = path.join(base, NAME);
  fs.mkdirSync(folder);
  const key = store.projectKey(folder);
  const same = [];
  for (const [what, spelling] of Object.entries(SPELLINGS)) {
    const other = path.join(base, spelling);
    if (!sameFolder(folder, other)) continue;
    same.push(what);
    assert.equal(store.projectKey(other), key, `${what}: one folder, two keys`);
  }
  t.diagnostic(`${process.platform}: same folder for ${same.join(', ') || 'no other spelling'}`);
  // The runners' macOS volume ignores case and Unicode form, so there the loop above must have compared every spelling.
  if (process.platform === 'darwin') assert.deepEqual(same, Object.keys(SPELLINGS));
  if (process.platform === 'win32') assert.ok(same.includes('case'));
  if (process.platform === 'linux' && !same.length) assert.notEqual(store.projectKey(path.join(base, SPELLINGS.case)), key);
});

test('a token map saved under the old key is found through another spelling of the folder', (t) => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'znvol-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'vault'), { mode: 0o700 });
  const folder = path.join(home, NAME);
  fs.mkdirSync(folder);
  const old = store.legacyProjectFile(folder, { home });
  fs.writeFileSync(old, 'fake-map', { mode: 0o600 });
  // Only macOS keys changed: there the map moves, and elsewhere the old key is the current one.
  assert.equal(store.migrateLegacyProject(folder, { home }), process.platform === 'darwin' ? 'migrated' : 'none');
  const other = path.join(home, SPELLINGS.case);
  const through = sameFolder(folder, other) ? other : folder;
  assert.equal(fs.readFileSync(store.projectFile(through, { home }), 'utf8'), 'fake-map');
});
