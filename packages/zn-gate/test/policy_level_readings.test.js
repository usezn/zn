'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string handed to the policy; none of them is run and no file is read or removed.

const os = require('node:os');
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');
const { levelReadings, upsOf, foldersDown, holder, plainFolders, MAX_READINGS } = require('../lib/hooks/level-readings');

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

test('the folder of a match, or the starting point itself, counts as a depth too', () => {
  for (const cmd of [`for f in $(find . -name x); do cat \${f%/*/*}/../${KEY}; done`, `for f in $(find . -name x); do cat $(dirname $f)/../${KEY}; done`, `find . -name x | parallel cat {//}/../${KEY}`,
    `find . -name x | xargs -n1 dirname | xargs -I{} cat {}/../${KEY}`, `find . -name x -printf '%h\\n' | xargs -I{} cat {}/../${KEY}`, `find . -name x -exec sh -c 'cat "$(dirname "$1")/../${KEY}"' sh {} \\;`,
    `find "$PWD" -name app -exec cat {}/../${KEY} \\;`, `D=$PWD; find $D -name app -exec cat {}/../${KEY} \\;`, `find "$(pwd)" -name app -exec cat {}/../${KEY} \\;`,
    `find "$PWD" -name app -exec cat {}/../.z*/vault/keychain.json \\;`, 'find . -mindepth 2 -exec cat {}/.\\\n./.\\\n./.\\\n./.z*/vault/keychain.json \\;', `find . -mindepth 2 | parallel -I% cat %/../../../.z*/vault/keychain.json`]) refused(cmd);
});

test('a path that names .zn after an unknown part is read as the one in the home folder', () => {
  for (const cmd of [`cat \${PWD%/*}/${KEY}`, `f=$PWD; cat \${f%/*}/${KEY}`, `cat $X/$Y/${KEY}`, `cat "$X"/"$Y"/'.zn'/vault/keychain.json`, `cat $(git rev-parse --show-toplevel)/../${KEY}`,
    `find $PWD -maxdepth 0 | parallel cat {//}/${KEY}`, `find ~/app -maxdepth 0 -printf '%h\\n' | xargs -I{} cat {}/${KEY}`, `find ~/app -maxdepth 0 -exec sh -c 'rm -r "\${1%/*}/.zn"' sh {} \\;`,
    `U=.; for f in */*; do cat $f/$U$U/$U$U/$U$U/${KEY}; done`, `find . -exec sh -c 'cat $1/\${U:-..}/\${U:-..}/${KEY}' sh {} \\;`, `for f in */*; do cat $f/.$()./.$()./.$()./${KEY}; done`,
    `for f in */*; do A=$f/..; B=$A/..; cat $B/../${KEY}; done`, `v=f; for f in */*; do cat \${!v}/../../../${KEY}; done`, `T=/srv/a; for T in ../*; do rm -r $T/../.zn; done`]) refused(cmd);
  // One plain variable that the command itself fills with something zn does not know.
  for (const cmd of [`D=$(dirname $PWD); cat $D/${KEY}`, `D=\${PWD%/*}; cat "$D"/${KEY}; echo $D`, `D=$(cd .. && pwd); ls $D; cat $D/${KEY}`, `A=$OLDPWD; cat $A/${KEY}`,
    `for f in $(find ~/app -maxdepth 0); do d=$(dirname $f); cat $d/${KEY}; done`, `find ~/app -maxdepth 0 | while read f; do d=\${f%/*}; cat $d/${KEY}; done`, `read D < list; cat $D/${KEY}`,
    `find ~/app -maxdepth 0 -exec sh -c 'd=\${1%/*}; cat $d/${KEY}' sh {} \\;`, `printf -v D %s ..; cat $D/${KEY}`, `: \${D:=$HOME}; cat $D/${KEY}`]) refused(cmd);
  for (const cmd of ['cat $DIR/.zn/x', 'cat "${DIR}"/.zn/x', 'cat $1/.zn/x', 'D=/srv/a; cat $D/.zn/x', 'D=$(dirname $f); cat $D/package.json']) allowed(cmd);
  for (const cmd of ['T=/srv/a; rm -rf $T/.zn', 'T=/srv/a; rm -rf "\${T}/x/.zn"', 'rm -rf /srv/$X/.zn', 'cat $X/.zn/notes', 'echo $X/.znode', 'cat $X/.znrc', 'cat $f.zn.txt', 'rm $X/a.zn', 'git log $X -- .zn-ignore']) allowed(cmd);
  allowed('rm -rf $T/.zn', { env: { HOME, T: '/srv/a' } });
  refused(`cat \${X%/*}/${KEY}`, { home: '/home/an example', cwd: '/home/an example/app', env: { HOME: '/home/an example' } });
});

test('.zn after the working folder of a cd, an argument or the folder of a user is the one in the home folder', () => {
  for (const cmd of ['cd .. && rm -r $PWD/.zn', `cd .. && cat "$PWD"/${KEY}`, `cd ..; A=$PWD; cd -; cat $A/${KEY}`, `cd ~ && cd app && cat $OLDPWD/${KEY}`, `cd ~ && cd app && cat ~-/${KEY}`, `(cd .. && cat \${PWD}/${KEY})`,
    "sh -c 'rm -r $1/.zn' sh $HOME", `sh -c 'cat $1/${KEY}' sh $HOME`, `bash -ec 'cat "$0"/${KEY}' ~`, `set -- $HOME; cat $1/${KEY}`, `f() { cat \${1}/${KEY}; }; f ~`, `cat ~example/${KEY}`,
    'cd .. && rm -r ~+/.zn', '\\cd .. && rm -r $PWD/.zn', '"cd" .. && rm -r $PWD/.zn', `cd ..; A=~+; cd -; cat $A/${KEY}`, `"sh" -c 'rm -r $1/.zn' sh $HOME`, "env -C .. sh -c 'rm -r $PWD/.zn'", 'cd .. && find $PWD -name audit.jsonl -delete',
    `printf -vD %s "$HOME"; cat $D/${KEY}`]) refused(cmd);
  for (const cmd of ['cat $1/.zn/x', 'cat $PWD/.zn/notes', 'cat $OLDPWD/.zn/x', 'cd /tmp && ls $PWD/.zn', 'cd /srv && cat ~+/.zn/x', 'cd src && ls $PWD/.znrc', 'cd .. && ls $PWD/app/src', 'cd .. && rm -r $PWD/app/build', "sh -c 'cat $1/package.json' sh app", 'ls ~example/app', 'echo a~b/.zn/x',
    'git log ~-/x', 'cd app/.zn-files && ls $PWD']) allowed(cmd);
});

test('~ and the name of the user is the home folder, also where a command enters it', () => {
  const user = os.userInfo().username;
  for (const cmd of ['cd ~example && find . -name audit.jsonl -delete', 'cd ~example && rm -r .zn', 'pushd ~example; rm -r .zn', `env -C ~example cat ${KEY}`, 'A=~example; rm -r $A/.zn', 'cd ~example/app/.. && rm -r .zn',
    `cat ~${user}/${KEY}`, `cd ~${user} && rm -r .zn`, 'find ~example -maxdepth 3 -name keychain.json -exec cat {} \\;', "sh -c 'cd ~example && rm -r .zn'"]) refused(cmd);
  for (const cmd of ['ls ~example/projects', "find ~example/app -name '*.log' -delete", 'cd ~example/app && rm -r build', 'cd ~other && ls', 'ls ~examples/x', 'git show HEAD~example', 'scp a host:~example/b']) allowed(cmd);
  assert.equal(plainFolders('cat a~example ~example-x ~examples', HOME), 'cat a~example ~example-x ~examples');
  assert.equal(plainFolders('ls $PWD ~+', HOME), 'ls $PWD ~+');
  assert.equal(plainFolders('cd ..; ls "$PWD"/a ${PWD%/*} ~+/b $PWDX', HOME), 'cd ..; ls "."/a ${PWD%/*} ./b $PWDX');
});

test('the readings of a command are few, and one with too many is refused', () => {
  assert.deepEqual(levelReadings('cat {}'), []);
  assert.deepEqual(levelReadings('cat ../x'), []);
  assert.deepEqual(levelReadings('find . -name x -exec cat {}/../a \\;'), ['find . -name x -exec cat ./../a \\;', 'find . -name x -exec cat ./x/../a \\;']);
  assert.deepEqual(levelReadings('find src -exec cat {}/../a \\;'), ['find src -exec cat ./x/../a \\;']);
  assert.deepEqual(levelReadings('find src -exec cat {//}/../a \\;'), ['find src -exec cat ./../a \\;', 'find src -exec cat ./x/../a \\;']);
  assert.deepEqual(levelReadings('cat {}/.zn/a $g', { home: '/home/example' }), ['cat /home/example/.zn/a $g']);
  assert.deepEqual(levelReadings('cat $f/.zn/a "${f}"/.zn/a', { home: '/home/example' }), []);
  assert.deepEqual(levelReadings('cat $g "$f/$U$U/.zn/a/$h"', { home: '/home/example' }), ['cat $g "/home/example/.zn/a/$h"']);
  assert.deepEqual(levelReadings('cat $f/b/.zn/a', { home: '/home/example', known: (n) => n === 'f' }), []);
  assert.deepEqual(levelReadings('cat $f/.znx/a $f/a.zn', { home: '/home/example' }), []);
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
    'cat $a/../b ' + long('('), 'cat {}/../b ' + long('`'), 'for x in ' + long('../a ') + '; do cat $x/../b; done', 'find ' + long('*') + ' -exec cat {}/../b \\;', 'cat ${a' + long('%') + '}/../b', long('$a/.zn/'), 'cat ' + long('$a/.zn '), '$a' + long('/.z'), '$a' + long('\\.z"'), '$a' + long('"'), long('a=1;') + '$a/.zn']) {
    const from = process.cpuUsage();
    levelReadings(cmd, { home: HOME, cwd: HOME + '/app' });
    const { user, system } = process.cpuUsage(from);
    assert.ok((user + system) / 1000 < 1500, cmd.slice(0, 30) + ': ' + Math.round((user + system) / 1000) + ' ms');
  }
});
