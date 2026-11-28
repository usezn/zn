'use strict';
// The 2 s scrubber caches expire on a monotonic clock: with the wall clock moved back, a secret added to
// .env after the first scan is still picked up once the cache time has passed. Invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('../lib/scrub/engine');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('local-source cache still expires when the wall clock jumps back two hours', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-scrub-clock-'));
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; fs.rmSync(dir, { recursive: true, force: true }); });
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const ctx = { cwd: dir, home, env: {} };
  const secret = ['zq9Xk2', 'LmWv7R', 'tYp4Hn', '8Bc3Df'].join('');
  const text = 'value is ' + secret;
  assert.equal(engine.scan(text, await engine.prepare(ctx)).length, 0);
  fs.writeFileSync(path.join(dir, '.env'), 'MY_SERVICE_TOKEN' + '=' + secret + '\n');
  // Wall clock set back two hours.
  Date.now = () => realNow() - 2 * 3600 * 1000;
  await wait(2200);
  assert.ok(engine.scan(text, await engine.prepare(ctx)).length > 0, 'the new .env value must be masked after the cache time');
});
