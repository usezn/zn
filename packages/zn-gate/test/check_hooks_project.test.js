'use strict';
process.env.ZN_STATS = 'off';

// zn-gate check --hooks on an Antigravity PROJECT install. The project hook is `sh -c <guard script>`: Antigravity splits
// the command on spaces and runs it with no shell, and the guard script has quotes and no spaces on purpose. check --hooks
// must read it the way Antigravity runs it, so it is OK; it used to report "cut in the wrong place" because of the quotes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('../lib/agents');
const { listHooks } = require('../lib/hooks-list');
const { tempDir } = require('./helpers/tmp');

const skip = process.platform === 'win32' && 'the Windows project hook is a PowerShell script (covered by the Windows tests)';

test('an Antigravity project install is OK in check --hooks (the guard script has quotes, but the first word is sh)', { skip }, (t) => {
  const dir = tempDir(t, 'zn-hooks-proj-');
  const home = tempDir(t, 'zn-hooks-proj-home-');
  getAdapter('antigravity').install({ scope: 'project', projectDir: dir });
  const data = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf8'));
  const command = data['zn-gate'].PreToolUse[0].hooks[0].command;
  assert.ok(/['"]/.test(command), 'the guard is expected to contain quotes: this test would check nothing otherwise');
  assert.equal(command.split(' ')[0], 'sh');

  // The project hook runs `zn` from the PATH (a teammate needs zn-gate installed): put a zn on the PATH of this check.
  const bin = tempDir(t, 'zn-hooks-proj-bin-');
  const zn = path.join(bin, 'zn');
  fs.writeFileSync(zn, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(zn, 0o755);
  const res = listHooks({ home, env: { HOME: home, PATH: bin + path.delimiter + process.env.PATH }, cwd: dir });
  const rows = res.agents.filter((a) => a.id === 'antigravity').flatMap((a) => a.files.filter((f) => f.scope === 'project').flatMap((f) => f.rows));
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].status, 'OK', rows[0].reason);
});
