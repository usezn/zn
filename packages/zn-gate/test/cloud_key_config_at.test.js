'use strict';
// Reading the cloud settings file at a given path, and the check that a marker belongs to the stored key.
// Everything runs in a temporary HOME with fake key values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cloudKey = require('../lib/cloud-key');

const KEY = 'zn_example_key_0123456789abcdef';
const OTHER_KEY = 'zn_example_key_fedcba9876543210';

async function withTempHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-config-at-'));
  const names = ['HOME', 'USERPROFILE', 'ZN_HOME', 'ZN_API_KEY'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.ZN_HOME;
  delete process.env.ZN_API_KEY;
  try {
    await fn(home, path.join(home, '.zn', 'config.json'));
  } finally {
    cloudKey._use(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function marker(store, last4) {
  return JSON.stringify({ cloud: { store, connectedAt: '2026-01-01T00:00:00.000Z', last4 } });
}

function fakeKeychain(value) {
  return { name: 'fake', slot: 'slot', impl: { store: () => {}, load: () => value, remove: () => {} } };
}

function fakeVault(value) {
  return {
    isUnlocked: async () => true,
    resolve: async () => value,
    removeSecret: async () => {},
  };
}

test('readMarker at a given path: a missing file or folder gives no marker', async () => {
  await withTempHome(async (home) => {
    assert.equal(cloudKey.readMarker(path.join(home, 'absent', 'config.json')), null);
    assert.equal(cloudKey.readMarker(path.join(home, 'config.json')), null);
    assert.equal(fs.existsSync(path.join(home, 'absent')), false);
  });
});

test('readMarker at a given path: an empty or blank file gives no marker', async () => {
  await withTempHome(async (home) => {
    const file = path.join(home, 'settings', 'config.json');
    for (const text of ['', '   ', '\n\n']) {
      writeFile(file, text);
      assert.equal(cloudKey.readMarker(file), null, JSON.stringify(text));
    }
  });
});

test('readMarker at a given path: invalid content gives no marker and the file is left as it was', async () => {
  await withTempHome(async (home) => {
    const file = path.join(home, 'settings', 'config.json');
    for (const text of ['{not json', '{"cloud":', 'null', 'false', '0', '"text"', '[]', '{"cloud":null}', '{"cloud":["keychain"]}']) {
      writeFile(file, text);
      assert.equal(cloudKey.readMarker(file), null, text);
      assert.equal(fs.readFileSync(file, 'utf8'), text);
    }
  });
});

test('readMarker at a given path: a folder in place of the file gives no marker', async () => {
  await withTempHome(async (home) => {
    const dir = path.join(home, 'settings', 'config.json');
    fs.mkdirSync(dir, { recursive: true });
    assert.equal(cloudKey.readMarker(dir), null);
  });
});

test('readMarker at a given path reads that file, not the one in the zn home folder', async () => {
  await withTempHome(async (home, homeFile) => {
    writeFile(homeFile, marker('keychain', KEY.slice(-4)));
    const other = path.join(home, 'other', 'config.json');
    assert.equal(cloudKey.readMarker(other), null);
    writeFile(other, '{not json');
    assert.equal(cloudKey.readMarker(other), null);
    writeFile(other, marker('vault', OTHER_KEY.slice(-4)));
    assert.deepEqual(cloudKey.readMarker(other), { store: 'vault', connectedAt: '2026-01-01T00:00:00.000Z', last4: OTHER_KEY.slice(-4) });
    assert.equal(cloudKey.readMarker().store, 'keychain');
  });
});

test('a keychain marker written for another key does not load the stored key', async () => {
  await withTempHome(async (home, file) => {
    assert.notEqual(KEY.slice(-4), OTHER_KEY.slice(-4));
    writeFile(file, marker('keychain', OTHER_KEY.slice(-4)));
    const deps = { native: fakeKeychain(KEY), vault: fakeVault(null) };
    assert.equal(cloudKey.isConnected(), true);
    assert.equal(await cloudKey.loadStoredKey(deps), null);
    assert.equal(await cloudKey.resolveApiKey({}, deps), null);
    // The same marker with the matching last four characters loads the key.
    writeFile(file, marker('keychain', KEY.slice(-4)));
    assert.deepEqual(await cloudKey.loadStoredKey(deps), { key: KEY, store: 'keychain' });
  });
});

test('a vault marker written for another key does not load the stored key', async () => {
  await withTempHome(async (home, file) => {
    writeFile(file, marker('vault', OTHER_KEY.slice(-4)));
    const deps = { native: null, vault: fakeVault(KEY) };
    assert.equal(await cloudKey.loadStoredKey(deps), null);
    assert.equal(await cloudKey.resolveApiKey({}, deps), null);
    writeFile(file, marker('vault', KEY.slice(-4)));
    assert.deepEqual(await cloudKey.loadStoredKey(deps), { key: KEY, store: 'vault' });
  });
});

test('a marker without last four characters proves no stored key', async () => {
  await withTempHome(async (home, file) => {
    writeFile(file, JSON.stringify({ cloud: { store: 'keychain' } }));
    assert.equal(await cloudKey.loadStoredKey({ native: fakeKeychain(KEY), vault: fakeVault(null) }), null);
    writeFile(file, JSON.stringify({ cloud: { store: 'vault', last4: '' } }));
    assert.equal(await cloudKey.loadStoredKey({ native: null, vault: fakeVault(KEY) }), null);
  });
});
