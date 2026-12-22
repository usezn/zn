'use strict';

// A variable the command sets to a value zn cannot know, followed by text that completes a protected name, is refused.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

function project(t) {
  const dir = tempDir(t, 'zn-unknown-var-');
  fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=fake-not-real-value\n');
  fs.writeFileSync(path.join(dir, 'notes'), 'hello\n');
  return dir;
}
const deny = (dir, cmd) => policy.bashDenial(cmd, { cwd: dir, home: dir, env: { HOME: dir } });

const REFUSED = [
  'a=$(echo x); cat ${a}v',
  'a=$(echo x); cat "${a}v"',
  'a=`echo x`; cat ${a}nv',
  'a=$(echo x); cat $a"v"',
  'read a; cat ${a}v',
  'read -r a; cat ${a}env',
  'while read a; do cat ${a}v; done',
  'read; cat ${REPLY}v',
  'for a; do cat ${a}v; done',
  'for a in $(ls); do cat ${a}v; done',
  'for a in *; do cat ${a}nv; done',
  'mapfile a; cat ${a[0]}v',
  'readarray -t a; cat ${a[1]}v',
  'read a; cat ${a}id_rsa',
  'read a; cat ${a}_rsa',
];
const ALLOWED = [
  'a=$(pwd); cat ${a}/notes',
  'a=$(pwd); cat ${a}x',
  'a=$(date); cat ${a}.txt',
  'read f; cat ${f}.txt',
  'read f; cat ${f}',
  'for f in $(ls); do cat $f; done',
  'for f in $(ls); do cat ${f}.bak; done',
  'for f in $(ls); do cat ${f}.example; done',
  'cat ${UNSET_BY_NOBODY}v',
  'cat ${CI_ENV}',
  'read name; echo hello ${name}',
  'read name; cat ${name}.log',
];

for (const c of REFUSED) test('refused: ' + JSON.stringify(c), (t) => assert.ok(deny(project(t), c)));
for (const c of ALLOWED) test('allowed: ' + JSON.stringify(c), (t) => assert.equal(deny(project(t), c), null));
