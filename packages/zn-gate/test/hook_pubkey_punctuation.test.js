'use strict';

// The hook's file check reads a public key the way the library path rule does: allowed, also when punctuation
// follows it; a private key stays blocked. Same table as sensitive_paths.test.js (shared with the Python package).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readDenial } = require('../lib/hooks/policy');
const { cases } = require(path.join(__dirname, 'fixtures', 'sensitive_path_cases.json'));

test('a public key with trailing punctuation is not refused by the hook; a private key is', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-pub-'));
  const ctx = { cwd: path.join(home, 'proj'), home };
  try {
    const pub = cases.filter((c) => c.kind === 'base' && /\.pub[^A-Za-z0-9_]*$/.test(c.path) && c.expect === 'allow');
    assert.ok(pub.length >= 6, 'public key cases: ' + pub.length);
    for (const c of pub) assert.strictEqual(readDenial(c.path, ctx), null, JSON.stringify(c.path));
    for (const p of ['~/.ssh/id_rsa', '~/.ssh/id_rsa;', '~/.ssh/id_rsa,', '~/.ssh/id_ed25519)', '~/.ssh/id_rsa.pub.']) {
      assert.ok(readDenial(p, ctx), JSON.stringify(p));
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
