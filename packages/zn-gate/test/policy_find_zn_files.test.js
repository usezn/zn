'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string handed to the policy; none of them is run and no file is read or removed.

const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');
const { globMatch, regexMayMatch, commandKind, _parseFind } = require('../lib/hooks/find-reach');

const HOME = '/home/example';
const deny = (cmd, extra) => policy.bashDenial(cmd, { home: HOME, cwd: HOME + '/app', env: { HOME }, ...extra });
const refused = (cmd, extra) => assert.match(String(deny(cmd, extra)), /zn's own folder/, cmd);
const allowed = (cmd, extra) => assert.equal(deny(cmd, extra), null, cmd);

test('a find that names a vault or log file is refused, whatever the name test and the action', () => {
  for (const by of ["-name secrets.age", "-name identity.age", "-name audit.jsonl", "-iname SECRETS.AGE", "-name 'secrets.*'", "-name '*.age'", "-name 'audit*'",
    "-name '[s]ecrets.age'", "-name 'secrets?age'", "-name \"sec\"rets.age", "-path '*/vault/*'", "-ipath '*/VAULT/*'", "-wholename '*/vault/secrets.age'",
    "-regex '.*secrets\\.age'", "-iregex '.*/IDENTITY\\.age'", "-regex '.*/\\(secrets\\|other\\)\\.age'", "\\( -name '*.tmp' -o -name '*.age' \\)", "-name x , -name '*.age'"]) {
    for (const act of ['-delete', '-exec rm {} +', '-exec rm -f {} \\;', '-execdir rm {} +', '-ok rm {} \\;', '-okdir rm {} \\;', "-exec sh -c 'rm \"$1\"' _ {} \\;", '-exec mv {} /srv/x \\;']) {
      refused(`find ~ ${by} ${act}`);
    }
  }
});

test('the names a find prints are followed into xargs, a loop and a substitution', () => {
  for (const cmd of ['find ~ -name secrets.age | xargs rm', 'find ~ -name secrets.age -print0 | xargs -0 rm -f', "find ~ -name '*.age' | grep -v x | xargs rm",
    "find ~ -name '*.age' | sudo xargs rm", "find ~ -name '*.age' | while read f; do rm \"$f\"; done", "for f in $(find ~ -name '*.age'); do rm \"$f\"; done",
    "while read f; do rm \"$f\"; done < <(find ~ -name '*.age')", "rm $(find ~ -name '*.age')", "rm `find ~ -name '*.age'`", "rm \"$(find ~ -name '*.age')\"",
    "echo \"$(find ~ -name '*.age' -delete)\""]) refused(cmd);
});

test('an option of sudo or xargs that takes a value does not hide the command after it', () => {
  for (const cmd of ['find ~ -type f -exec sudo -u root rm {} +', "find ~ -name '*.age' | xargs -I {} rm {}", "find ~ -name '*.age' | xargs -I{} sh -c 'rm {}'",
    "find ~ -name '*.age' -print0 | xargs -0 -n 1 -P 4 rm", "find ~ -name '*.age' | sudo -u root xargs rm", 'find ~ -name identity.age -exec sudo -u root cat {} +']) refused(cmd);
  allowed("find . -name '*.pyc' | xargs -I {} rm {}");
  allowed("find ~ -name '*.age' | xargs -I {} ls {}");
});

test('the starting point is read like the shell and find read it', () => {
  for (const start of ['$HOME', '"$HOME"', '~/', '/home', '../', '-L ~', '-H -O3 ~', '~/app ~', '~/*', '~/.*', '/home/*', '$SOMEWHERE']) refused(`find ${start} -name '*.age' -delete`);
  refused("cd ~ && find . -name '*.age' -delete");
  refused("cd $SOMEWHERE && find . -name '*.age' -delete");
  refused("find . -name '*.age' -delete", { cwd: HOME });
  refused("find -name '*.age' -delete", { cwd: HOME });
  refused("sudo find ~ -name '*.age' -delete");
  refused("find /srv/state -name '*.age' -delete", { env: { HOME, ZN_HOME: '/srv/state/zn' } });
});

test('a find from the home folder that changes every file is refused, and the way out in the message works', () => {
  for (const by of ['-type f', '-type f -mtime +30', '-size +1M', '-not -name keep']) {
    refused(`find ~ ${by} -delete`);
    allowed(`find ~ ${by} -not -path "*/.zn/*" -delete`);
  }
  refused('find ~ -type f | xargs rm');
});

test('-prune leaves the folder out only when the action does not search it first', () => {
  const pruned = "find ~ -path '*/.z?' -prune -o -name '*.age' ";
  allowed(pruned + '-exec rm {} +');
  refused(pruned + '-delete');
  refused("find ~ -path ~/x -prune -o -name '*.age' -exec rm {} +");
});

test('ordinary clean-ups and searches stay allowed', () => {
  for (const cmd of ['find . -name "*.tmp" -delete', "find . -name '*.pyc' | xargs rm", 'find . -type f -mtime +1 -delete', 'find . -name audit.jsonl -delete',
    "find ~/app -name '*.age' -delete", "find ~ -name '*.tmp' -delete", 'find ~ -name .DS_Store -delete', "find ~ -name '*.log' -mtime +7 -delete",
    "find ~ -name '*.orig' -print0 | xargs -0 rm -f", 'find ~ -type d -name node_modules -exec rm -rf {} +', 'find ~ -type d -empty -delete',
    'find ~ -maxdepth 1 -type f -delete', "find ~ -regex '.*\\.\\(tmp\\|bak\\)' -delete", 'find ~ -name secrets.age', 'find ~ -name secrets.age -exec ls -l {} +',
    'find ~ -type f | wc -l; rm "$tmp"', "find ~ -name '*.age' -not -path '*/.zn/*' -delete", 'git commit -m "find ~ -name secrets.age -delete"']) allowed(cmd);
});

test('a key file of the vault is not read through find either', () => {
  for (const act of ['cat {} +', 'head -c 99 {} \\;', 'cp {} /srv/x \\;']) refused(`find ~ -name identity.age -exec ${act}`);
});

test('globMatch follows the find rules and says when it is not sure', () => {
  assert.equal(globMatch('*', '.zn', false), 2);
  assert.equal(globMatch('a*c', 'a/b/c', false), 2);
  assert.equal(globMatch('[!s]*', 'secrets', false), 0);
  assert.equal(globMatch('[[:alpha:]]ecrets', 'secrets', false), 1);
  assert.equal(globMatch('\\*', 'a', false), 0);
  assert.equal(globMatch('$X', 'a', false), 1);
  assert.equal(globMatch('[ab', '[ab', false), 2);
});

test('regexMayMatch rules a pattern out only when it needs text the path does not have', () => {
  const p = '/home/example/.zn/vault/secrets.age';
  for (const no of ['.*\\.tmp', '.*/build/.*', '.*\\.\\(tmp\\|bak\\)', '.*(tmp|bak)']) assert.equal(regexMayMatch(no, p), 0, no);
  for (const may of ['.*', '.*\\.age', '.*secretsx?\\.age', '.*x*', '.*\\(x\\|.*\\)', '.*[s]ecrets.*', '.*(tmp)?\\.age', '.*secrets\\|x']) assert.equal(regexMayMatch(may, p), 1, may);
});

test('commandKind reads through wrappers', () => {
  assert.equal(commandKind(['sudo', '-n', 'rm', '{}']), 'change');
  assert.equal(commandKind(['env', 'A=1', '/bin/rm', '{}']), 'change');
  assert.equal(commandKind(['sed', '-i', 's/a/b/', '{}']), 'change');
  assert.equal(commandKind(['sed', '-n', '1p', '{}']), 'read');
  assert.equal(commandKind(['sudo', '-u', 'root', 'rm', '{}']), 'change');
  assert.equal(commandKind(['xargs', '-I', '{}', 'rm', '{}']), 'change');
  assert.equal(commandKind(['xargs', '-I', '{}', 'ls', '{}']), 'list');
  assert.equal(commandKind(['ls', '{}']), 'list');
  assert.equal(commandKind(['mytool', '{}']), 'other');
});

test('long and deeply nested expressions are answered in time, and never let through', () => {
  const t0 = Date.now();
  assert.throws(() => _parseFind(['~', ...Array(5000).fill('('), '-delete']), /nested/);
  assert.notEqual(deny(`find ~ ${'\\( '.repeat(3000)}-name '*.age' ${'\\) '.repeat(3000)}-delete`), null);
  assert.notEqual(deny(`find ~ ${"-name '*a*a*a*a*b' -o ".repeat(500)}-name '*.age' -delete`), null);
  assert.equal(globMatch('*a'.repeat(1500) + 'b', 'a'.repeat(300), false), 0);
  assert.equal(regexMayMatch('(' + '(a*)*'.repeat(500) + ')', '/x'), 1);
  assert.ok(Date.now() - t0 < 5000, String(Date.now() - t0));
});

test('the last -maxdepth counts, and one zn cannot read is no limit', () => {
  refused('find ~ -maxdepth 1 -maxdepth 9 -name secrets.age -delete');
  refused('find ~ -maxdepth 1 -maxdepth "$N" -name secrets.age -delete');
  allowed('find ~ -maxdepth 9 -maxdepth 1 -name secrets.age -delete');
});

test('an operator or a set in a -regex is not text the path must have', () => {
  for (const by of ["-regex '.*/secrets\\.\\w\\w\\w'", "-regex '.*/secrets\\.\\w\\{3\\}'", "-regextype posix-extended -regex '.*/secrets\\.\\w{3}'", "-regex '.*/\\bsecrets\\b\\.age'",
    "-regex '.*\\Wage'", "-regex '.*\\<secrets\\>.*'", "-regex '.*/secret[]sxyz]\\.age'", "-regex '.*/secrets[^]xyz]age'", "-regextype posix-extended -regex '((.*tmp)|.*age)'"]) refused(`find ~ ${by} -delete`);
  allowed("find ~ -regex '.*\\.tmp\\w*' -delete");
  allowed("find ~ -regex '.*\\w\\.bak' -delete");
});

test('a list handed to xargs without a pipe is followed', () => {
  for (const cmd of ["xargs rm < <(find ~ -name '*.age')", "< <(find ~ -name '*.age') xargs rm", "xargs -a <(find ~ -name '*.age') rm", "find ~ -name '*.age' > /srv/l; xargs rm < /srv/l"]) refused(cmd);
  for (const cmd of ["xargs rm < <(find ~ -name '*.tmp')", "xargs rm < <(find . -name '*.age')", "xargs ls < <(find ~ -name '*.age')"]) allowed(cmd);
});

test('what a find prints is followed into a shell that runs it', () => {
  for (const cmd of ["find ~ -name secrets.age -printf 'rm %p\\n' | sh", "find ~ -name '*.age' | sed 's/^/rm /' | bash", "find ~ -name '*.age' | sed 's/^/rm /' | sudo bash -s",
    "eval \"$(find ~ -name '*.age' -printf 'rm %p;')\"", "bash -c \"$(find ~ -name '*.age' -printf 'rm %p;')\"", "bash <(find ~ -name '*.age' -printf 'rm %p')", "source <(find ~ -name '*.age' -printf 'rm %p')"]) refused(cmd);
  for (const cmd of ["find ~ -name '*.log' | sed 's/^/rm /' | bash", 'find . -name "*.sh" | sh', "find ~ -name '*.age'; bash build.sh", "bash backup.sh $(find ~ -name '*.age')", "cat <(find ~ -name '*.age')",
    "diff <(find ~ -name '*.age') <(ls)"]) allowed(cmd);
});

test('a find with many starting points, tests and long patterns is answered in time', () => {
  const fill = (head, unit, tail = '') => head + unit.repeat(Math.floor((100000 - head.length - tail.length) / unit.length)) + tail;
  const dots = Array.from({ length: 250 }, (_, i) => '/' + './'.repeat(i)).join(' ');
  const slow = [
    'find ' + '/ '.repeat(12000) + '-name a ' + '-o -name a '.repeat(6000),
    `find ${dots} -path '*a' ` + "-o -path '*a' ".repeat(2200),
    fill('find / -name a ', "-o -name '" + '*a'.repeat(1500) + "b' "),
    fill('find /' + './'.repeat(2000) + " -path '*a' ", "-o -path '" + '*.'.repeat(1500) + "b' "),
    fill("find ~ -regex 'x' ", "-o -regex '.*b.*c' "),
    fill("find ~ -regex 'x' ", "-o -regex '" + '[a'.repeat(1900) + "' "),
    'find ' + Array.from({ length: 12000 }, (_, i) => '/a' + i).join(' ') + ' -delete',
    fill('', "find ~ -name '*.age' | sort; ", 'rm "$x"'),
  ];
  for (const cmd of slow) {
    const t0 = Date.now();
    deny(cmd);
    // About 0.1 to 0.6 s on a free machine; the room is for a busy one.
    assert.ok(Date.now() - t0 < 4000, cmd.slice(0, 40) + ' ' + (Date.now() - t0));
  }
  assert.match(String(deny(slow[1])), /too many paths/);
  // Past the cap it is refused even when what it looks for comes last.
  assert.notEqual(deny(`find ${dots} -path '*a' ` + "-o -path '*a' ".repeat(2200) + "-o -path '*.age' -delete"), null);
});

test('the same folder written many times is one starting point', () => {
  refused('find ' + '~ '.repeat(3000) + "-name '*.age' -delete");
  allowed('find ' + '~ '.repeat(3000) + "-name '*.tmp' -delete");
});
