'use strict';
process.env.ZN_STATS = 'off';

// A project rules file that is a named pipe must never make zn-gate wait: it is refused with the strict default
// (the rules block until the file is fixed). A .znrules over 256 KB keeps its `secret:` lines.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');

const RULES = path.join(__dirname, '..', 'lib', 'rules.js');
const EXACT = path.join(__dirname, '..', 'lib', 'scrub', 'exact.js');

const mkfifo = process.platform === 'win32' ? null : spawnSync('mkfifo', ['--version']).error ? null : 'mkfifo';
const skip = mkfifo ? false : 'mkfifo is not available';

// Runs in a child so that a regression (a blocked read) fails the test by timeout instead of hanging the runner.
function inChild(cwd, code) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['-e', code], { cwd, encoding: 'utf8', timeout: 8000, env: { ...process.env, ZN_STATS: 'off' } });
  return { r, ms: Date.now() - started };
}

for (const name of ['.znrules', 'zn.config.json']) {
  test(`a named pipe in place of ${name} is refused at once with the strict default`, { skip }, (t) => {
    const dir = tempDir(t, 'zn-fifo-rules-');
    const fifo = path.join(dir, name);
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    const { r, ms } = inChild(dir, `
      const rules = require(${JSON.stringify(RULES)});
      const cfg = rules.loadCustomConfig(true);
      const res = rules.evaluate('echo hello', { tool: 'Bash' });
      console.log(JSON.stringify({ errors: cfg.errors, file: cfg.file, rule: res && res.rule, verdict: res && res.verdict }));
    `);
    assert.equal(r.error, undefined, 'the read did not block: ' + (r.error && r.error.message));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(ms < 6000, 'answered quickly');
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(out.file, name);
    assert.deepEqual(out.errors, ['it is not a regular file, so zn-gate did not read it']);
    assert.equal(out.verdict, 'block');
    assert.equal(out.rule, 'custom:invalid_rules');
  });
}

test('the output check answers without waiting on a named pipe rules file', { skip }, (t) => {
  const dir = tempDir(t, 'zn-fifo-rules-out-');
  assert.equal(spawnSync('mkfifo', [path.join(dir, '.znrules')]).status, 0);
  const { r } = inChild(dir, `
    const rules = require(${JSON.stringify(RULES)});
    const cfg = rules.loadCustomConfig(true);
    console.log(JSON.stringify({ n: cfg.errors.length }));
  `);
  assert.equal(r.error, undefined);
  assert.equal(JSON.parse(r.stdout.trim()).n, 1);
});

