'use strict';

// The commands inside a command substitution, backticks, an assignment value or a process substitution are checked like the
// same commands at the start of a line.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

const REFUSED = [
  'echo $(npm i -g zn-gate)',
  'x=$(npm i -g zn-gate)',
  'ls $(npm i -g zn-gate)',
  'true && echo $(npm rebuild -g zn-gate)',
  'echo $(node lib/agents/refresh.js)',
  'echo `node lib/agents/refresh.js`',
  'cat <(npm i -g zn-gate)',
  'cat >(npm i -g zn-gate)',
  'echo "`npm i -g zn-gate`"',
  'echo "$(npm i -g zn-gate)"',
  'echo $(echo $(npm i -g zn-gate))',
  'echo $(cd node_modules/zn-gate && npm rebuild)',
  'echo $(zn audit --approve)',
  'echo $(zn "audit" --approve)',
  "echo $(zn au'd'it --approve)",
  'x=$(zn hooks install claude)',
];
const ALLOWED = [
  'echo $(npm --version)',
  'x=$(node -v)',
  'echo $(npm i -g some-other-package)',
  'x=$(npm i -g left-pad); echo $x',
  'echo `npm ls`',
  'cat <(npm view left-pad version)',
  "echo '$(npm i -g zn-gate)'",
  'echo $(echo $(npm test))',
];

for (const c of REFUSED) test('refused: ' + JSON.stringify(c), (t) => {
  const d = tempDir(t, 'zn-nested-admin-');
  assert.ok(policy.bashDenial(c, { cwd: d, home: d, env: {} }));
  assert.ok(policy.adminCommand(c));
});
for (const c of ALLOWED) test('allowed: ' + JSON.stringify(c), (t) => {
  const d = tempDir(t, 'zn-nested-admin-');
  assert.equal(policy.bashDenial(c, { cwd: d, home: d, env: {} }), null);
});
