'use strict';
process.env.ZN_STATS = 'off';

// The exact-value layer reads the `secret:` lines of .znrules in full, and never waits on a named pipe.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const EXACT = path.join(__dirname, '..', 'lib', 'scrub', 'exact.js');
const skip = process.platform === 'win32' || spawnSync('mkfifo', ['--version']).error ? 'mkfifo is not available' : false;

function inChild(cwd, code) {
  return { r: spawnSync(process.execPath, ['-e', code], { cwd, encoding: 'utf8', timeout: 8000, env: { ...process.env, ZN_STATS: 'off' } }) };
}

test('a .znrules over 256 KB still contributes its secret: lines', (t) => {
  const dir = tempDir(t, 'zn-big-znrules-');
  const home = tempDir(t, 'zn-big-znrules-home-');
  const secret = 'ExampleSecret' + 'Zq9'.repeat(4);
  const filler = '# ' + 'x'.repeat(200) + '\n';
  const body = filler.repeat(Math.ceil((300 * 1024) / filler.length)) + 'secret: DEPLOY_KEY=' + secret + '\n';
  assert.ok(body.length > 256 * 1024);
  fs.writeFileSync(path.join(dir, '.znrules'), body);
  const X = require('../lib/scrub/exact');
  const found = X.collectSources({ env: {}, cwd: dir, home });
  assert.ok(found.some((e) => e.origin === 'znrules' && e.value === secret), 'the secret line after the 256 KB mark is kept');
});

test('a named pipe in place of .znrules adds no secret values and does not block', { skip }, (t) => {
  const dir = tempDir(t, 'zn-fifo-znrules-exact-');
  const home = tempDir(t, 'zn-fifo-znrules-exact-home-');
  assert.equal(spawnSync('mkfifo', [path.join(dir, '.znrules')]).status, 0);
  const { r } = inChild(dir, `
    const X = require(${JSON.stringify(EXACT)});
    console.log(JSON.stringify(X.collectSources({ env: {}, cwd: process.cwd(), home: ${JSON.stringify(home)} }).filter((e) => e.origin === 'znrules').length));
  `);
  assert.equal(r.error, undefined);
  assert.equal(r.stdout.trim(), '0');
});
