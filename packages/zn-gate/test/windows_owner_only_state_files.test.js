'use strict';
/* On Windows, evidence.jsonl, stats.json and config.json get the explicit owner-only access list (lib/vault/winacl.js),
 * not only the list inherited from their folder. No Windows machine is needed: the platform and the helper are stubbed. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const winacl = require('../lib/vault/winacl');
const stats = require('../lib/stats');
const statsShare = require('../lib/stats-share');
const cloudKey = require('../lib/cloud-key');
const { logEvidence } = require('../lib/evidence');

function withPlatform(platform, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const realEnsure = winacl.ensurePrivate;
  const calls = [];
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  winacl.ensurePrivate = (target, opts) => { calls.push({ target, opts }); };
  try { return fn(calls); } finally {
    Object.defineProperty(process, 'platform', real);
    winacl.ensurePrivate = realEnsure;
  }
}

function tmpHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-winstate-'));
  const saved = process.env.ZN_HOME;
  const savedStats = process.env.ZN_STATS;
  process.env.ZN_HOME = home;
  delete process.env.ZN_STATS;
  return { home, done() {
    if (saved === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = saved;
    if (savedStats !== undefined) process.env.ZN_STATS = savedStats;
    fs.rmSync(home, { recursive: true, force: true });
  } };
}

for (const platform of ['win32', 'linux']) {
  const expected = platform === 'win32';

  test('stats.json gets the owner-only list only on Windows (' + platform + ')', () => {
    const h = tmpHome();
    try {
      withPlatform(platform, (calls) => {
        stats.record({ layer: 'hook', agent: 'codex', checked: 1 });
        const file = path.join(h.home, 'stats.json');
        assert.ok(fs.existsSync(file));
        assert.deepEqual(calls.map((c) => c.target), expected ? [file] : []);
        if (expected) assert.equal(calls[0].opts.dir, false);
      });
    } finally { h.done(); }
  });

  test('config.json (stats sharing) gets the owner-only list only on Windows (' + platform + ')', () => {
    const h = tmpHome();
    try {
      withPlatform(platform, (calls) => {
        statsShare.setShare(true);
        const file = path.join(h.home, 'config.json');
        assert.ok(fs.existsSync(file));
        assert.deepEqual(calls.map((c) => c.target), expected ? [file] : []);
      });
    } finally { h.done(); }
  });

  test('config.json (cloud key setting) that exists already is not set again (' + platform + ')', () => {
    const h = tmpHome();
    try {
      withPlatform(platform, (calls) => {
        const file = path.join(h.home, 'config.json');
        fs.writeFileSync(file, JSON.stringify({ cloud: { store: 'vault', last4: 'abcd' }, other: 1 }));
        cloudKey.forgetMarker();
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { other: 1 });
        assert.deepEqual(calls, []); // the file existed already: the list is set when a file is created
      });
    } finally { h.done(); }
  });

  test('evidence.jsonl gets the owner-only list when it is created, on Windows only (' + platform + ')', () => {
    const h = tmpHome();
    try {
      withPlatform(platform, (calls) => {
        const log = path.join(h.home, 'evidence.jsonl');
        logEvidence({ agent: 'codex', tool_name: 'Bash', verdict: 'allow', rule: 'R1' }, log, { noStats: true });
        logEvidence({ agent: 'codex', tool_name: 'Bash', verdict: 'allow', rule: 'R2' }, log, { noStats: true });
        assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 2);
        // Once, when the file is created; a later append keeps the list it has.
        assert.deepEqual(calls.map((c) => c.target), expected ? [log] : []);
      });
    } finally { h.done(); }
  });
}

test('a failure of the helper does not break the evidence log or the stats', () => {
  const h = tmpHome();
  try {
    withPlatform('win32', () => {
      winacl.ensurePrivate = () => { throw new Error('no powershell'); };
      const log = path.join(h.home, 'evidence.jsonl');
      assert.doesNotThrow(() => logEvidence({ agent: 'codex', tool_name: 'Bash', verdict: 'allow', rule: 'R1' }, log, { noStats: true }));
      assert.doesNotThrow(() => stats.record({ layer: 'hook', agent: 'codex', checked: 1 }));
    });
  } finally { h.done(); }
});

test('a second write of stats.json or config.json does not call the helper again (only a new file does)', () => {
  const h = tmpHome();
  try {
    withPlatform('win32', (calls) => {
      stats.record({ layer: 'hook', agent: 'codex', checked: 1 });
      stats.record({ layer: 'hook', agent: 'codex', checked: 1 });
      statsShare.setShare(true);
      statsShare.setShare(false);
      assert.deepEqual(calls.map((c) => path.basename(c.target)).sort(), ['config.json', 'stats.json']);
    });
  } finally { h.done(); }
});
