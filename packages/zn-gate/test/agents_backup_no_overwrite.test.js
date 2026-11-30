'use strict';

// A backup that already exists is never overwritten: the first one can be the only copy of the file as it was.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const cfg = require('../lib/agents/config-file');
const { tempDir } = require('./helpers/tmp');

test('backups made in the same second keep every copy and never overwrite', (t) => {
  const dir = tempDir(t, 'zn-bak-');
  const file = path.join(dir, 'settings.json');
  const RealDate = Date;
  const fixed = new RealDate('2026-01-02T03:04:05.000Z').getTime();
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } };
  t.after(() => { global.Date = RealDate; });
  const dests = [];
  for (const body of ['first', 'second', 'third']) {
    fs.writeFileSync(file, body);
    dests.push(cfg.backup(file));
  }
  assert.equal(new Set(dests).size, 3);
  assert.match(path.basename(dests[0]), /^settings\.json\.bak-zn-20260102T030405$/);
  assert.match(path.basename(dests[1]), /\.bak-zn-20260102T030405-1$/);
  assert.match(path.basename(dests[2]), /\.bak-zn-20260102T030405-2$/);
  assert.deepEqual(dests.map((d) => fs.readFileSync(d, 'utf8')), ['first', 'second', 'third']);
});

test('a missing file has no backup', (t) => {
  assert.equal(cfg.backup(path.join(tempDir(t, 'zn-bak-'), 'none.json')), null);
});

test('claude-code uses the same non-overwriting backup', (t) => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agents', 'claude-code.js'), 'utf8');
  assert.match(src, /const backup = cfg\.backup;/);
});
