'use strict';
// saveKey refuses a value that is not a usable API key before it touches any store or writes the marker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cloudKey = require('../lib/cloud-key');

async function withTempHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-cloud-key-errors-'));
  const saved = process.env.ZN_HOME;
  process.env.ZN_HOME = path.join(home, '.zn');
  try {
    await fn(path.join(home, '.zn'));
  } finally {
    cloudKey._use(null);
    if (saved === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// Backends that fail the test if saveKey reaches them.
function untouchedDeps() {
  const touched = () => { throw new Error('a store was used'); };
  return {
    native: { name: 'fake', slot: 'slot', impl: { store: touched, load: touched, remove: touched } },
    vault: { isUnlocked: touched, setSecret: touched },
  };
}

const CASES = [
  ['undefined', undefined],
  ['null', null],
  ['a number', 1234567890123456789],
  ['an empty string', ''],
  ['only spaces', '                    '],
  ['a string shorter than 16 characters', 'zn_example_shrt'],
  ['a string longer than 256 characters', 'zn_' + 'x'.repeat(254)],
  ['a string with a space inside', 'zn_example key_0123456789'],
  ['a string with a character outside the allowed set', 'zn_example/key_0123456789'],
];

for (const [label, value] of CASES) {
  test(`saveKey rejects ${label} with "not a usable API key"`, async () => {
    await withTempHome(async (znHome) => {
      await assert.rejects(cloudKey.saveKey(value, untouchedDeps()), (e) => {
        assert.equal(e.constructor, Error);
        assert.equal(e.message, 'not a usable API key');
        assert.equal(e.code, undefined);
        return true;
      });
      assert.equal(fs.existsSync(path.join(znHome, 'config.json')), false);
    });
  });
}
