'use strict';

// Variables set by a loop are followed like plain assignments: the command is checked once for each value.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const policy = require('../lib/hooks/policy');
const { tempDir } = require('./helpers/tmp');

function project(t) {
  const dir = tempDir(t, 'zn-loop-vars-');
  fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=fake-not-real-value\n');
  fs.writeFileSync(path.join(dir, 'notes'), 'hello\n');
  return dir;
}
const deny = (dir, cmd) => policy.bashDenial(cmd, { cwd: dir, home: dir, env: { HOME: dir } });

const REFUSED = [
  'a=.en; cat ${a}v',
  'for a in .en notes; do cat ${a}v; done',
  'for a in notes .en; do cat ${a}v; done',
  'for a in "notes" \'.en\'; do cat ${a}v; done',
  'for a in {.en,notes}; do cat ${a}v; done',
  'select a in .en x; do cat ${a}v; done',
  'for a in x; do for b in .en z; do cat ${b}v; done; done',
  'for b in .en; do for a in x y; do cat ${b}v; done; done',
  'for a in .en; do :; done; cat ${a}v',
  'for a in .en; do b=$a; cat ${b}v; done',
  'for a in .en\nx; do cat ${a}v; done',
];
const ALLOWED = [
  'for a in notes todo; do cat $a; done',
  'for a in notes todo; do cat ${a}; done',
  'for a in x y; do for b in notes z; do cat $a$b; done; done',
  'for a in .en; do echo $a; done',
  'for a in 1 2 3; do echo $a; done',
  'for ((i=0;i<3;i++)); do echo $i; done',
  'for a in notes; do cat $a; done; a=x; echo ${a}v',
  'for a; do echo $a; done',
  'while read a; do echo $a; done',
  'for a in $(ls); do echo $a; done',
];

for (const c of REFUSED) test('refused: ' + JSON.stringify(c), (t) => assert.ok(deny(project(t), c)));
for (const c of ALLOWED) test('allowed: ' + JSON.stringify(c), (t) => assert.equal(deny(project(t), c), null));

test('too many readings fall back to unknown and stay allowed for plain names', (t) => {
  const words = Array.from({ length: 12 }, (_, i) => 'n' + i).join(' ');
  assert.equal(deny(project(t), 'for a in ' + words + '; do for b in ' + words + '; do cat $a$b; done; done'), null);
});
