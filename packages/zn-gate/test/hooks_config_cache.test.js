'use strict';

process.env.ZN_STATS = 'off';

// The hook settings are read and parsed once per process while config.json does not change, and a change (or a torn
// rewrite) is picked up at the next read. Fake values only; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const runner = require('../lib/hooks/runner');
const { tempDir } = require('./helpers/tmp');

function setup(t, content, aged) {
  const home = tempDir(t, 'zn-cfgcache-');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  const file = path.join(home, '.zn', 'config.json');
  write(file, content, aged);
  runner.resetConfigCache(aged ? -Infinity : undefined);
  return { home, file };
}

function write(file, content, aged) {
  fs.writeFileSync(file, content);
  if (aged) { const old = new Date(Date.now() - 3600 * 1000); fs.utimesSync(file, old, old); }
}

function countReads(file, fn) {
  const real = fs.readFileSync;
  let n = 0;
  fs.readFileSync = function (p, ...rest) { if (String(p) === file) n++; return real.call(this, p, ...rest); };
  try { fn(); } finally { fs.readFileSync = real; }
  return n;
}

test('an unchanged config.json is read and parsed once for several lookups', (t) => {
  const { home, file } = setup(t, '{"hooks":{"egressCheck":"off"}}', true);
  const reads = countReads(file, () => {
    for (let i = 0; i < 4; i++) assert.equal(runner.readConfig(home).hooks.egressCheck, 'off');
  });
  assert.equal(reads, 1);
});

test('a config.json rewritten between two lookups is read again (same size, and a fresh file)', (t) => {
  const { home, file } = setup(t, '{"hooks":{"egressCheck":"off"}}', false);
  assert.equal(runner.readConfig(home).hooks.egressCheck, 'off');
  write(file, '{"hooks":{"egressCheck":"ask"}}', false);
  assert.equal(runner.readConfig(home).hooks.egressCheck, 'ask');
  runner.resetConfigCache();
  // a file that was just written is never remembered, so a same-size rewrite in the same clock tick is seen
  write(file, '{"hooks":{"egressCheck":"off"}}', false);
  assert.equal(runner.readConfig(home).hooks.egressCheck, 'off');
  write(file, '{"hooks":{"egressCheck":"deny"}}', false);
  assert.equal(runner.readConfig(home).hooks.egressCheck, 'deny');
});

test('a config.json that becomes torn after a good read is strict, and a repair is read again', (t) => {
  const { home, file } = setup(t, '{"hooks":{"blockDestructiveCommands":false}}', false);
  assert.equal(runner.readConfig(home).hooks.blockDestructiveCommands, false);
  write(file, '{"hooks":{"blockDestructiveCommands":false', false);
  const strict = runner.readConfig(home);
  assert.equal(strict.hooks.blockDestructiveCommands, true);
  assert.equal(strict.hooks.egressCheck, 'deny');
  assert.equal(runner.readConfig(home).hooks.blockDestructiveCommands, true, 'a torn file is not remembered as good');
  write(file, '{"hooks":{"blockDestructiveCommands":false}}', false);
  assert.equal(runner.readConfig(home).hooks.blockDestructiveCommands, false);
});

test('a config.json that is removed gives the defaults at once', (t) => {
  const { home, file } = setup(t, '{"hooks":{"egressCheck":"off"}}', true);
  assert.equal(runner.readConfig(home).hooks.egressCheck, 'off');
  fs.unlinkSync(file);
  assert.deepEqual(runner.readConfig(home), {});
});

test('a same-size rewrite inside one clock tick is seen even when the stat signature is unchanged', (t) => {
  // a file changed less than two seconds ago is not trusted on its signature: the bytes are compared
  const { home, file } = setup(t, '{"hooks":{"egressCheck":"off"}}', false);
  const before = fs.statSync(file, { bigint: true });
  assert.equal(runner.readConfig(home).hooks.egressCheck, 'off');
  write(file, '{"hooks":{"egressCheck":"ask"}}', false);
  const real = fs.statSync;
  fs.statSync = function (p, opts) {
    if (String(p) === file && opts && opts.bigint) return before;
    return real.call(this, p, opts);
  };
  try {
    assert.equal(runner.readConfig(home).hooks.egressCheck, 'ask');
  } finally {
    fs.statSync = real;
  }
});
