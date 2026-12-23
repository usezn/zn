'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string handed to the policy; none of them is run and no file is read or removed.

const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');
const { levelReadings, upsOf, foldersDown, holder, MAX_READINGS } = require('../lib/hooks/level-readings');

const HOME = '/home/example';
const deny = (cmd, extra) => policy.bashDenial(cmd, { home: HOME, cwd: HOME + '/app', env: { HOME }, ...extra });
const refused = (cmd, extra) => assert.notEqual(deny(cmd, extra), null, cmd);
const allowed = (cmd, extra) => assert.equal(deny(cmd, extra), null, cmd);
const KEY = '.zn/vault/keychain.json';

test('a command that -execdir runs is read in the folder of a match at any level', () => {
  for (const cmd of [`cat ../../../${KEY}`, `cat '../../../${KEY}'`, `cat ..//.././../${KEY}`, `cat ../../../../${KEY}`, `cat {}/../../../../${KEY}`, 'rm -r ../../.zn', 'truncate -s 0 ../../../.zn/audit.jsonl',
    `env -C ../../.. cat ${KEY}`, `sh -c 'cat ../../../${KEY}'`, "sh -c 'cd ../../.. && rm -r .zn'", `cp ../../../${KEY} /srv/k`, 'tar cf /srv/z.tar ../../../.zn', `find . -name y -execdir cat ../../../${KEY} \\;`]) {
    refused(`find . -name x -execdir ${cmd} \\;`);
  }
  refused(`find ~/app/src -name x -execdir cat ../../../${KEY} \\;`, { cwd: '/srv' });
  refused(`find . -name x -okdir cat ../../../${KEY} \\;`);
  refused(`find a b c d e f g h -name x -execdir cat ../../../../${KEY} \\;`);
  for (const cmd of ['cat ../README.md', 'cp {} ../backup/', 'git -C .. status', 'node ../../run.js {}', "sh -c 'cd .. && ls'", 'rm ../obj/{}', 'rm -r {}']) allowed(`find . -name x -execdir ${cmd} \\;`);
  allowed("find a b c d e f g h i j -name '*.js' -execdir cat ../LICENSE \\;");
});

test('a path that a command does not spell out is read at each depth when .. follows it', () => {
  for (const cmd of [`find . -mindepth 2 -exec cat {}/../../../${KEY} \\;`, `find . -mindepth 2 -exec cat "{}"/../../../${KEY} \\;`, `find . -mindepth 2 -exec cat {}/../../../${KEY} {} +`,
    'find . -mindepth 2 -exec rm -r ./{}/../../../.zn \\;', `find . -mindepth 2 -exec sh -c 'cat "$1/../../../${KEY}"' sh {} \\;`, `find . -mindepth 2 -exec sh -c 'cat {}/../../../${KEY}' \\;`,
    `find . -mindepth 2 | xargs -I{} cat {}/../../../${KEY}`, 'find . -mindepth 2 | xargs -I % rm -r %/../../../.zn', 'ls -d */* | xargs -I NAME rm -r NAME/../../../.zn', 'ls -d */* | parallel rm -r {}/../../../.zn',
    `for d in $(find . -mindepth 2); do cat $d/../../../${KEY}; done`, `for d in */*/; do cat "\${d%/}/../../../${KEY}"; done`, `for f in */*/x; do cat $(dirname $f)/../../../${KEY}; done`,
    `find . -mindepth 2 | while read d; do cat "$d/../../../${KEY}"; done`, `cat "$(find . -mindepth 2 | head -1)/../../../${KEY}"`, `parallel cat {1}/../../../${KEY} ::: a/b c/d`,
    `UP=../../..; find . -mindepth 2 -exec cat {}/$UP/${KEY} \\;`, `U=..; for d in */*; do cat $d/$U/$U/\${U}/${KEY}; done`, `for d in */*; do cat $d/$'\\x2e.'/../../${KEY}; done`, `find . -maxdepth 0 -exec cat {}/../${KEY} \\;`]) refused(cmd);
  // The starting points say where the paths are, wherever the command runs.
  refused(`find ~/app/src -mindepth 1 -exec cat {}/../../../${KEY} \\;`, { cwd: '/srv' });
  refused(`for d in ~/app/*; do cat $d/../../${KEY}; done`, { cwd: '/srv' });
  for (const cmd of ['find . -name node_modules -exec rm -r {}/../dist \\;', 'find . -name src -exec cat {}/../../package.json \\;', "find . -name '*.md' -exec cp {} ../docs/ \\;", 'find packages -name dist -exec rm -rf {}/../../build \\;',
    "find . -name '*.txt' | xargs -I{} cp {} ../out/", 'for d in $(find . -name src); do ls $d/../..; done', 'for f in a b c; do cp $f ../out; done', 'cd "$DIR/.." && make', 'tar -C "$DIR/.." -xf x.tar',
    'for f in ../a ../b ../c; do cp $f ../out; done', 'cp "$SRC"/../*.md docs/', 'node "$(npm root)/../scripts/x.js"', 'find . -name .git -exec dirname {} \\; | xargs -I{} git -C {} log ..origin/main']) allowed(cmd);
});

test('the readings of a command are few, and one with too many is refused', () => {
  assert.deepEqual(levelReadings('cat {}'), []);
  assert.deepEqual(levelReadings('cat ../x'), []);
  assert.deepEqual(levelReadings('find . -name x -exec cat {}/../a \\;'), ['find . -name x -exec cat ./x/../a \\;']);
  assert.deepEqual(levelReadings('find . -exec cat {}/../a \\;'), ['find . -exec cat ./../a \\;', 'find . -exec cat ./x/../a \\;']);
  assert.equal(upsOf('cat ../../a ..b c..'), 2);
  assert.equal(upsOf('cd ..; cd ..; cat ../a ../b'), 3);
  assert.equal(upsOf('cd ..; '.repeat(40)), 8);
  assert.equal(upsOf('cat ..a a.. ...'), 0);
  assert.equal(upsOf('cp ' + '../a '.repeat(50) + '../../../../../../b'), 6);
  assert.deepEqual(foldersDown('/', 1), ['/', '/x']);
  assert.deepEqual(holder('src/lib/'), { folder: 'src', self: false });
  assert.deepEqual(holder('~'), { folder: '~', self: true });
  const many = Array.from({ length: MAX_READINGS + 1 }, (_, n) => '/srv/' + n + '/a').join(' ');
  assert.equal(levelReadings('find ' + many + ' -exec cat {}/../b \\;'), null);
  refused('find ' + many + ' -exec cat {}/../b \\;');
});

test('a long command with .. and unknown paths is answered in time', () => {
  const N = 90000;
  const long = (unit) => unit.repeat(Math.floor(N / unit.length));
  for (const cmd of [long('{}/../'), long('$a/../'), long('$(b)/../'), 'cat $a/' + long('../'), 'xargs -I% rm %/.. ' + long('%'), long('xargs -I% rm %/..;'), 'find ' + long('a ') + ' -exec cat {}/../b \\;', 'cat {}/../' + 'a'.repeat(N), 'cat {}/../' + long('/'),
    'cat $a/../b ' + long('('), 'cat {}/../b ' + long('`'), 'for x in ' + long('../a ') + '; do cat $x/../b; done', 'find ' + long('*') + ' -exec cat {}/../b \\;', 'cat ${a' + long('%') + '}/../b']) {
    const from = process.cpuUsage();
    levelReadings(cmd, { home: HOME, cwd: HOME + '/app' });
    const { user, system } = process.cpuUsage(from);
    assert.ok((user + system) / 1000 < 1500, cmd.slice(0, 30) + ': ' + Math.round((user + system) / 1000) + ' ms');
  }
});
