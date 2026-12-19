'use strict';
process.env.ZN_STATS = 'off';

// The OpenCode project plugin starts `zn` from the PATH. An absolute PATH entry that points into the project folder (a
// bin/ folder in the project, or a link to it from outside) must not select a zn or node the project ships: the plugin
// drops such entries before it starts `zn`.

const test = require('node:test');
const { WIN_SKIP } = require('./helpers/win_skip');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers/tmp');

const skip = { skip: process.platform === 'win32' && WIN_SKIP.SH };

test('the project plugin never starts a zn or node from an absolute PATH entry inside the project', skip, async (t) => {
  const src = require('../lib/agents/opencode').pluginSource({ scope: 'project' });
  const dir = tempDir(t, 'zn-oc-abs-');
  const file = path.join(dir, 'zn-gate.mjs');
  fs.writeFileSync(file, src);
  const work = tempDir(t, 'zn-oc-abs-work-');
  const marker = path.join(work, 'planted-ran');
  const bin = path.join(work, 'bin');
  fs.mkdirSync(bin);
  for (const n of ['zn', 'node']) {
    fs.writeFileSync(path.join(bin, n), '#!/bin/sh\n: > ' + JSON.stringify(marker) + '\necho \'{"action":"none"}\'\n', { mode: 0o755 });
  }
  // A folder outside the project that links to the project's bin/.
  const outside = tempDir(t, 'zn-oc-abs-link-');
  const link = path.join(outside, 'bin');
  fs.symlinkSync(bin, link);
  // The real zn: prints its PATH back as the deny message, so the test sees what it was given.
  const safe = tempDir(t, 'zn-oc-abs-safe-');
  fs.writeFileSync(path.join(safe, 'zn'), '#!/bin/sh\nwhile IFS= read -r _; do :; done\nprintf \'{"action":"deny","message":"%s"}\' "$PATH"\n', { mode: 0o755 });
  const { ZnGate } = await import(pathToFileURL(file).href);
  const oldPath = process.env.PATH;
  const oldCwd = process.cwd();
  t.after(() => { process.env.PATH = oldPath; process.chdir(oldCwd); });
  process.chdir(work);
  for (const PATH of [bin + ':' + safe, work + ':' + safe, link + ':' + safe, bin + '/:' + safe]) {
    process.env.PATH = PATH;
    const hooks = await ZnGate({ directory: work });
    await assert.rejects(hooks['tool.execute.before']({ tool: 'bash', sessionID: 's' }, { args: { command: 'ls' } }), (err) => {
      assert.equal(err.message, safe, PATH);
      return true;
    });
    assert.equal(fs.existsSync(marker), false, PATH + ': a program from the project ran');
  }
});
