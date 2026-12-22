'use strict';

process.env.ZN_STATS = 'off';

// Static checks only: every command is a string handed to the policy; none of them is run and no file is read or removed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
  assert.equal(commandKind(['sed', '-n', '1p', '{}']), 'other');
  assert.equal(commandKind(['sed', '-n', '1p'], 'text'), 'list');
  assert.equal(commandKind(['cat', '{}']), 'read');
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
  for (const cmd of ["find ~ -name '*.log' | sed 's/^/rm /' | bash", 'find . -name "*.sh" | sh', "find ~ -name '*.age'; bash build.sh", "cat <(find ~ -name '*.age')",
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

test('from the home folder or above, what can touch zn files is refused whether or not the expression names them', () => {
  for (const cmd of ["rm $(find ~ -type f)",
    "for f in $(find ~ -type f); do rm \"$f\"; done",
    "find ~ -type f | while read f; do rm \"$f\"; done",
    "xargs rm < <(find ~ -type f)",
    "find ~ -type f | sed 's/^/rm /' | sh",
    "find ~ -type f -exec cp /dev/null {} \\;",
    "find ~ -type f -exec gzip {} +",
    "find ~ -type f -exec rsync --remove-source-files {} /srv/x \\;",
    "find ~ -type f -exec sh /srv/x.sh {} +",
    "find ~ -type f | xargs gzip",
    "find ~ -type f | xargs -n1 gzip -- cat",
    "find ~ -name '[a-z]*.[a-z]*' -exec gzip {} +",
    "find ~ -name secrets.age | xargs cat",
    "find ~ -name secrets.age | cpio -o",
    "find ~ -name secrets.age | tar cf /srv/x -T -",
    "tar cf /srv/x $(find ~ -name secrets.age)",
    "cat $(find ~ -name secrets.age)",
    "find ~ -name audit.jsonl | while read f; do : > \"$f\"; done",
    "find ~ -name audit.jsonl | python3 -c 'x'",
    "find /proc/self/root/home/example -type f -delete",
    "find -L /proc/self/root -name secrets.age -delete",
    "find /proc/self/cwd/.. -type f -delete",
    "find \"$(echo ~)\" -type f -delete",
    "find $(echo ~) -type f -delete",
    "X=$(echo ~); find \"$X\" -type f -delete",
    "find ~example -type f -delete",
    "cd; find \"$PWD\" -type f -delete",
    "cd && find $PWD -type f -delete",
    "find $(printenv HOME) -type f -delete",
    "find /home -maxdepth 1 -name example -exec rm -rf {} +",
    "find /home -maxdepth 1 -type d | xargs rm -r",
    "find /home -maxdepth 1 -name 'ex*' -exec mv {} /srv/x \\;",
    "find ~ -name team.json -delete",
    "find ~ -name requests.jsonl -delete",
    "find ~ -name keychain.json -exec cat {} +",
    "find ~ -type f -empty -delete",
    "find ~ -empty -delete",
    "{ find ~ -type f; } | xargs gzip",
    "(find ~ -type f) | xargs gzip",
    "f=$(find ~ -name secrets.age); cp \"$f\" /srv/x",
    "find ~ -type f | sort -o /srv/x | xargs rm",
    "find ~ -type f -exec sort -o {} {} \\;",
    "find ~ -type f -exec awk 1 {} +",
    "find ~ -type f | tee /srv/x",
    "find ~ -type f > >(xargs gzip)",
    "mapfile -t a < <(find ~ -type f)",
    "echo $(find ~ -type f) | xargs gzip"]) refused(cmd);
});

test('reading, listing and counting from the home folder, and any find in a project, stay allowed', () => {
  for (const cmd of ["find ~ -name '*.pyc' -delete",
    "find ~ -type f | wc -l",
    "find ~ -type f -exec grep -l x {} +",
    "find ~ -type f | xargs grep x",
    "find ~ -type f | head -5",
    "find ~ -maxdepth 1 | ls",
    "find ~ -type f 2>/dev/null | sort | uniq | head",
    "n=$(find ~ -type f | wc -l); echo $n",
    "echo \"$(find ~ -type f | wc -l)\"",
    "find ~ -type d -name node_modules -exec rm -rf {} +",
    "find ~ -type d -empty -delete",
    "find . -type f | xargs gzip",
    "find . -name '*.js' -exec sed -i s/a/b/ {} +",
    "for f in $(find . -name '*.js'); do rm \"$f\"; done",
    "find . -type f | while read f; do mv \"$f\" x; done",
    "find ~/app -type f -exec gzip {} +",
    "find src test -name '*.ts' | xargs prettier --write",
    "find ~ -type f | wc -l; rm \"$tmp\"",
    "find ~ -name '*.log' -mtime +7 -delete",
    "find ~ -name '*.age' | grep -v x",
    "find ~ -type f -size +100M -exec ls -lh {} \\;",
    "find ~ -type f -exec du -h {} + | sort -rh | head -20",
    "find \"$X\" -type f -delete",
    "find \"$(git rev-parse --show-toplevel)\" -type f -name '*.o' -delete",
    "find $(pwd) -type f -delete",
    "find ~ -name package.json -not -path '*/node_modules/*' | xargs cat",
    "find ~ -type f | sed 's/a/b/' | head",
    "find / -name libssl.so 2>/dev/null",
    "find ~ -name '*.pyc' | xargs rm"]) allowed(cmd);
});

test('a block repeated many times before a pipe is answered in time', () => {
  const t0 = Date.now();
  deny('while x; do find ~ -type f; done | sort; '.repeat(2400));
  assert.ok(Date.now() - t0 < 4000, String(Date.now() - t0));
});

test('wrappers, blocks, nested commands and odd starting points do not hide what takes the files', () => {
  for (const cmd of ["find ~ -type f -exec grep -l x {} + | xargs gzip",
    "find ~ -type f -print0 | sort -z | xargs -0 gzip",
    "find ~ -type f | grep x | cat | xargs -I{} sh -c 'gzip {}'",
    "find ~ -type f | xargs env gzip",
    "find ~ -type f | xargs sudo -u root gzip",
    "find ~ -type f | xargs -P4 -n1 -I{} mv {} /srv/x",
    "find ~ -type f -exec env A=1 gzip {} +",
    "find ~ -type f -exec timeout 5 gzip {} +",
    "find ~ -type f -exec nice -n 5 gzip {} +",
    "if true; then find ~ -type f; fi | xargs gzip",
    "while read f; do gzip \"$f\"; done <<< \"$(find ~ -type f)\"",
    "while read f; do gzip \"$f\"; done < <(find ~ -type f | sort)",
    "a=($(find ~ -type f)); gzip \"${a[@]}\"",
    "gzip `find ~ -type f`",
    "find ~ -type f |& xargs gzip",
    "find ~ -type f 2>&1 | xargs gzip",
    "find ~ -type f |\n xargs gzip",
    "find ~ -type f \\\n | xargs gzip",
    "(cd ~ && find . -type f) | xargs gzip",
    "cd ~ && find . -type f | xargs gzip",
    "cd ~; for f in $(find . -type f); do mv $f x; done",
    "find ~ -type f | parallel gzip",
    "find ~ -type f -exec sed -n 'w /srv/x' {} \\;",
    "find ~ -type f -exec sed -e p -e 'w /srv/x' {} \\;",
    "find ~ -type f | xargs sed -i s/a/b/",
    "find ~ -type f -exec uniq /dev/null {} \\;",
    "find ~ -type f -exec xxd /srv/a {} \\;",
    "find ~ -type f -exec less -o {} /srv/a \\;",
    "find ~ -type f | xargs rg --pre gzip x",
    "bash -c 'find ~ -type f | xargs gzip'",
    "find $HOME/. -type f | xargs gzip",
    "find / -type f -exec gzip {} +",
    "find ~root -type f -delete",
    "find ${PWD}/.. -type f -delete",
    "find $PWD/.. -type f -delete",
    "find /proc/1/root/home -type f -delete",
    "find /proc/self/task/1/cwd/.. -type f -delete",
    "find ~ -maxdepth 0 -exec rm -rf {} +",
    "find ~ -depth -type f -print | cpio -pdm /srv/x",
    "find ~ -name '.z*' -exec cp -r {} /srv/x \\;",
    "find / -maxdepth 2 -name example -exec tar cf /srv/x {} +",
    "find ~ -type f | tail -5 | xargs gzip",
    "find ~ -type f | wc -l | xargs echo; find ~ -type f | xargs gzip",
    "find ~ -name secrets.age | xargs base64",
    "echo \"$(cat $(find ~ -name secrets.age))\"",
    "cat < $(find ~ -name secrets.age)",
    "find ~ -name identity.age -exec base64 {} \\;",
    "find ~ -type f | perl -ne 'chomp; unlink'",
    "cp $(find ~ -name secrets.age | head -1) /srv/x",
    "find ~ -type f -exec echo {} \\; | xargs gzip",
    "find ~ -type f -exec chmod 000 {} +"]) assert.notEqual(deny(cmd), null, cmd);
});

test('everyday finds outside zn files stay allowed', () => {
  for (const cmd of ["find ~ -type f | sort | uniq -c | sort -rn | head",
    "find ~ -maxdepth 2 -type d | head -20",
    "find / -type f -size +1G 2>/dev/null | xargs ls -lh",
    "find ~ -type f | grep -c x",
    "find ~ -name '*.md' | xargs wc -l",
    "find ~ -type d -name .git",
    "find .. -name '*.o' -delete",
    "find . -exec chmod 644 {} +",
    "find /tmp/x -type f | xargs gzip",
    "find ~/app -type f | while read f; do gzip \"$f\"; done",
    "(cd ~/app && find . -type f) | xargs gzip",
    "tar czf x.tgz $(find . -type f)",
    "find ~ -iname '*.PNG' -exec mv {} ~/pics \\;",
    "find ~ -name 'package-lock.json' -delete",
    "find ~ -name '*.ts' | awk '{print $1}'",
    "find ~ -maxdepth 1 -name '.*rc' -exec cat {} +",
    "git ls-files | xargs gzip",
    "find /usr /etc -name '*.conf' | xargs cp -t /srv/x",
    "find ~/Downloads -type f -mtime +30 -delete",
    "find ~ -mindepth 1 -maxdepth 1 -name Downloads -exec rm -r {} +",
    "find /home -maxdepth 1 -type d | wc -l",
    "find ~ -type f -name '*.jpg' -print0 | xargs -0 -I{} cp {} /srv/x"]) allowed(cmd);
});

// ---- names of zn's files may only end on the terminal or in a known reader, and the find itself has to be written out
const OLD_AND_NEW = {
  'options and words in front of the program': ["find ~ -type f | xargs -Ils gzip ls", "find ~ -type f -exec env -uC gzip ls {} \\;", "find ~ -type f | xargs sudo -ph gzip ls", "find ~ -type f | xargs -Es gzip cat",
    "find ~ -type f -exec nice -nn gzip ls {} +", "find ~ -type f -exec sudo ls {} +", "find ~ -type f | xargs --arg-file=/srv/l ls", "find ~ -type f | xargs -a /srv/l ls", "find ~ -type f | xargs -I ls ls"],
  'a reader that is not the system one': ["find ~ -type f -exec ./ls {} +", "find ~ -type f | xargs /srv/x/cat", "find ~ -type f -exec ~/bin/head {} \\;", "./grep x $(find ~ -type f)", "find ~ -type f | ./sort | xargs ls",
    "PATH=/srv/x:$PATH find ~ -type f -exec ls {} +", "find ~ -type f -exec env PATH=/srv/x ls {} +", "export PATH=/srv/x:$PATH; find ~ -type f | xargs ls", "LD_PRELOAD=/srv/x.so find ~ -type f -exec ls {} +",
    "ls() { gzip \"$@\"; }; ls $(find ~ -type f)", "function sort { xargs gzip; }; find ~ -type f | sort", "alias ls=gzip\nls $(find ~ -type f)", "hash -p /srv/x ls; ls $(find ~ -type f)", "enable -f /srv/x.so echo; echo $(find ~ -type f)"],
  'a reader that can write': ["find ~ -type f | xargs -n 2 uniq", "find ~ -type f | xargs -n 2 xxd -r", "find ~ -type f -exec uniq -u {} +", "find ~ -type f | xargs sort", "find ~ -type f -exec file {} +", "find ~ -type f -exec sed -n 1p {} \\;",
    "find ~ -type f | sort -o /srv/x", "find ~ -type f | tee /srv/x", "find ~ -type f | xargs grep --file=/srv/x"],
  'an action zn does not read': ["find ~ -type f -delete$EMPTY", "find ~ -type f $ACTION", "find ~ -type f \"$ACTION\"", "find ~ -type f $(echo -delete)", "A=-delete; find ~ -type f $A", "A='-o -delete'; find ~ -name '*.pyc' $A",
    "find ~ -name '*.pyc' $(echo -o -delete)", "find ~ -type f ${A:--delete}", "find ~ -type f -d{elete,epth}", "find ~ -type f \\-delete", "find ~ -type f -delet[e]", "echo -delete | xargs find ~ -type f", "find ~ $X -type f",
    "find ~ -type f -mtime -$DAYS", "find ~ -type f -fprint /srv/l", "find ~ -type f -fls /srv/l", "find ~ -type f -execdir ls {} \\;", "find ~ -type f -ok ls {} \\;"],
  'names that leave another way': ["f(){ find ~ -type f; }; rm $(f)", "f()\n{\n find ~ -type f\n}\nf", "f() ( find ~ -type f ); f", "function f { find ~ -name '*.age'; }; rm $(f)", "f(){ find ~ -type f \"$@\"; }; f -delete",
    "coproc find ~ -type f; xargs rm <&\"${COPROC[0]}\"", "find ~ -type f > /srv/l", "find ~ -type f | cat >> /srv/l", "{ find ~ -type f; } > /srv/l", "( find ~ -type f ) > /srv/l", "for x in 1; do find ~ -type f; done > /srv/l",
    "exec > /srv/l; find ~ -type f", "l=$(find ~ -type f)", "export l=$(find ~ -type f)", "l=($(find ~ -type f))", "find ~ -type f &> /srv/l", "find ~ -type f | { read a; xargs gzip; }", "find ~ -type f | ( xargs gzip )", "find ~ -type f -exec cat {} + > /srv/l"],
  'starting points': ["for d in ~; do find \"$d\" -type f -delete; done", "for d in /srv ~/app/..; do find $d -type f -delete; done", "find $'/home/example' -type f -delete", "find $'/home/\\x65xample' -type f -delete", "D=$(dirname ~/x); find \"$D\" -type f -delete",
    "find `dirname ~/x` -type f -delete", "find ~root/../home/example -type f -delete", "find ~other/../example -type f -delete", "find ~root/.. -type f -delete", "find $(realpath ~/) -type f -delete", "D=$(dirname ~/); find $D -type f -delete", "cd /proc/self/root/home/example && find . -type f -delete", "cd /proc/self/cwd/.. && find . -type f -delete",
    "sudo -D ~ find . -type f -delete", "sudo --chdir=/home find . -type f -delete", "find /proc/self/root/proc/self/root/home/example -name '*.age' -delete", "find /proc/1/cwd/home/example -name '*.age' -delete"],
};

for (const [what, cmds] of Object.entries(OLD_AND_NEW)) test('refused: ' + what, () => { for (const cmd of cmds) assert.notEqual(deny(cmd), null, cmd); });

test('a variable without quotes may be empty, and one the environment holds is read', () => {
  refused('find $X -type f -delete', { cwd: HOME });
  refused('find ${X} $Y -type f -delete', { cwd: '/home' });
  allowed('find "$X" -type f -delete', { cwd: HOME });
  allowed('find $X /srv/x -type f -delete', { cwd: HOME });
  allowed('find $X -type f -delete');
  assert.notEqual(deny('find "$OLDPWD" -type f -delete', { env: { HOME, OLDPWD: HOME } }), null);
  refused('find $XDG_CONFIG_HOME/.. -type f -delete', { env: { HOME, XDG_CONFIG_HOME: HOME + '/.config' } });
  allowed('find $OUT_DIR -type f -delete', { cwd: HOME, env: { HOME, OUT_DIR: HOME + '/app/out' } });
});

test('what everyday finds from the home folder still do', () => {
  for (const cmd of ["find ~ -type f | sort | tail -20", "find ~ -type f | sort | uniq -c | sort -rn", "find ~ -type f | sed 's|.*/||' | sort", "find ~ -type f | less", "find ~ -type f 2>/dev/null", "find ~ -type f 2>&1 | head",
    "find ~ -type f -print0 | xargs -0 grep -l foo", "find ~ -type f | xargs -r -n 50 -P 4 wc -l", "find ~ -type f | xargs -I {} ls -l {}", "find ~ -type f -exec /bin/ls -lh {} +", "find ~ -type f -exec grep -Hn -e foo {} \\;",
    "find ~ -type f -printf '%s %p\\n' | sort -n", "find ~ \\\n -type f \\\n -name '*.py'", "find ~ -name \"$NAME\"", "find ~ -name \\*.py", "find ~ -name \"*.log\" -mtime +$DAYS -delete", "find ~ -name '*.{pyc,pyo}' -delete", "find ~ -name '*.tmp' -exec rm {} \\;",
    "find ~ -name '__pycache__' -type d -prune -exec rm -rf {} +", "find ~ -name '*cache*' -delete", "{ find ~ -type f; } | head", "( find ~ -type f ) | head", "if [ -n \"$(find ~ -name '*.age')\" ]; then echo y; fi", "grep -rn find ~/ $opts",
    "find ~ -not -path '*/.zn/*' -type f -mtime +$N -exec gzip {} +", "for d in ~/app /srv/x; do find \"$d\" -type f -delete; done", "clean() { find . -name '*.o' -delete; }; clean", "D=$(dirname ~/proj/a); find \"$D\" -type f -delete",
    "export PATH=/srv/x:$PATH; find ~ -name '*.py' | head"]) allowed(cmd);
});

test('long patterns full of brackets, and long pipes of finds, are answered in time', () => {
  const p = (n) => "'" + '['.repeat(n) + ']'.repeat(n) + "'";
  const many = (unit, n) => Array(n).fill(unit).join(' ');
  for (const cmd of ['find / /home ~ ' + many('-iregex ' + p(2000) + ' -o', 23) + ' -print', 'find ~ ' + many('-iregex ' + p(2000) + ' -o', 23) + ' -print', 'find ~ ' + many('-regex ' + p(2000) + ' -o', 5) + ' -print',
    'find ~ -regex ' + p(2000) + ' -print', 'find ~ -regex ' + p(1000) + ' -print', 'find ~ ' + many('-iregex ' + p(2000) + ' -o', 23) + ' -print; echo done', 'find ~ ' + many('-regex ' + p(2000) + ' -o', 23) + ' -delete',
    Array(2400).fill('find ~ -maxdepth 1 -name vault').join(' | '), 'find ~ -type f ' + '$A '.repeat(6000), 'find ~ -type f | xargs ' + '-n 1 '.repeat(18000) + 'ls', 'f() { '.repeat(12000) + 'find ~ -type f', 'find ~ ' + '\\'.repeat(90000),
    // Sets that are never closed: the pattern is read in one pass.
    'find ~ ' + many("-name '" + '['.repeat(4000) + "' -o", 23) + ' -print', "find ~ -name '" + '['.repeat(4000) + "' -print", 'find ~ ' + many("-name '" + '[a'.repeat(2000) + "' -o", 23) + ' -print', 'find ~ ' + many("-path '" + '[[:'.repeat(1300) + "]' -o", 23) + ' -print',
    'find ~ ' + many("-iname '" + '[\\]'.repeat(1300) + "' -o", 23) + ' -print', 'f"' + "'".repeat(5000) + 'ind ~ -delete', 'f"i'.repeat(30000) + ' find ~']) {
    const t0 = Date.now();
    deny(cmd);
    assert.ok(Date.now() - t0 < 2000, cmd.slice(0, 60) + ' ' + (Date.now() - t0));
  }
});

test('a link in the project that leads to the home folder is a start in the home folder', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-find-link-')));
  try {
    const app = path.join(home, 'app');
    fs.mkdirSync(path.join(app, 'src'), { recursive: true });
    try { fs.symlinkSync('..', path.join(app, 'up'), 'dir'); fs.symlinkSync('src', path.join(app, 'code'), 'dir'); } catch (_) { return; } // no right to make links here
    const at = (cmd, cwd = app) => policy.bashDenial(cmd, { home, cwd, env: { HOME: home } });
    for (const cmd of ['find up/ -type f -delete', 'find -L up -type f -delete', 'find ./up/. -type f -exec gzip {} +', 'find up/app/.. -type f -delete', 'find src/../up/ -type f | xargs gzip', 'cd up && find . -type f -delete', 'cd up/ && find "$PWD" -type f -delete', 'find u[p]/ -type f -delete', 'find u?/ -type f -delete', 'find ./u*/ -type f -delete', 'find up/.z?/ -type f -delete']) assert.match(at(cmd) || '', /zn's own folder/, cmd);
    for (const cmd of ['find code/ -type f -delete', 'find up/app/src -type f -delete', 'find -L src -type f -delete', 'find s*/ -type f -delete', 'find cod[e]/ -type f -delete', "find up/ -name '*.pyc' -delete"]) assert.equal(at(cmd), null, cmd);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a find that starts in a known project folder is decided as before, whatever it does with the files', () => {
  const ends = ['-delete', '-exec sed -i s/a/b/ {} +', '-exec rm {} \\;', '-exec chmod +x {} +', '| xargs rm', '-print0 | xargs -0 sed -i s/a/b/', '-exec ./tool {} +', '-ok rm {} \\;', '> files.txt', '| tee files.txt', '-fprint files.txt', '$ARGS', '-mtime +$DAYS -delete', '| while read f; do rm "$f"; done'];
  for (const start of ['.', './', 'src', './src', '~/app', '"$HOME/app"', HOME + '/app/src', '"$PWD"', '~/app ~/other', 'src/../lib', '$(pwd)', '']) {
    for (const end of ends) for (const tests of ['-type f', "-type f -name '*.txt'"]) allowed('find ' + start + ' ' + tests + ' ' + end);
  }
  for (const end of ends) {
    allowed('cd ~/app/src && find . -type f ' + end);
    allowed('clean() { find . -type f ' + end + '; }; clean');
    allowed('for d in src lib; do find $d -type f ' + end + '; done');
  }
});

test("zn's folder is found where it really is when the home folder, or ~/.zn itself, is a link", () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-find-home-')));
  try {
    const real = path.join(base, 'var', 'me');
    const link = path.join(base, 'home', 'me');
    for (const d of [path.join(real, 'app', 'src'), path.join(base, 'disk', 'state')]) fs.mkdirSync(d, { recursive: true });
    try { fs.symlinkSync('var', path.join(base, 'home'), 'dir'); fs.symlinkSync('..', path.join(real, 'app', 'up'), 'dir'); } catch (_) { return; } // no right to make links here
    const check = (what) => {
      for (const home of [real, link]) for (const at of [real, link]) {
        const run = (cmd) => policy.bashDenial(cmd, { home, cwd: path.join(at, 'app'), env: { HOME: home } });
        const where = what + ', home ' + path.relative(base, home) + ', working folder ' + path.relative(base, at) + ': ';
        for (const start of ['~', '..', 'up/', real, link, path.dirname(real), path.dirname(link)]) assert.match(run('find ' + start + ' -type f -delete') || '', /zn's own folder/, where + start);
        for (const start of ['.', 'src', real + '/app', link + '/app', '~/app']) assert.equal(run('find ' + start + ' -type f -delete'), null, where + start);
      }
    };
    check('~/.zn not there');
    fs.symlinkSync(path.join(base, 'disk', 'state'), path.join(real, '.zn'), 'dir');
    check('~/.zn a link');
    for (const home of [real, link]) {
      const run = (cmd) => policy.bashDenial(cmd, { home, cwd: path.join(real, 'app'), env: { HOME: home } });
      for (const start of [path.join(base, 'disk'), path.join(base, 'disk', 'state')]) assert.notEqual(run('find ' + start + ' -type f -delete'), null, start);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a value written against its option is read in the few exact forms, and only with a reader', () => {
  for (const cmd of ['xargs -n1 basename', 'xargs -n1 ls', 'xargs -P4 grep foo', 'xargs -L1 wc -l', 'xargs -I{} ls {}', 'xargs -I{} grep -l foo {}', 'xargs -P4 -n50 grep -l foo']) allowed('find ~ -type f | ' + cmd);
  for (const cmd of ['xargs -0r ls -l', 'xargs -r0 wc -l', 'xargs -0rt ls', 'xargs -0 -n1 ls']) allowed('find ~ -type f -print0 | ' + cmd);
  for (const cmd of ["grep --include=*.py foo {} +", "grep --include='*.py' foo {} +", 'grep --exclude=*.o --exclude-dir=.git -r foo {} +', 'egrep --color=never foo {} +', 'fgrep --color=auto foo {} +', 'stat --format=%s {} +', "stat --printf='%s %n\\n' {} +",
    'ls --color=never -l {} +', 'ls --time-style=long-iso -l {} +', 'ls --sort=size {} +']) allowed('find ~ -type f -exec ' + cmd);
  // The same forms in front of a program that changes files, and forms that only look like them.
  for (const cmd of ['xargs -n1 rm', 'xargs -L1 rm', 'xargs -0r sed -i s/a/b/', 'xargs -r0 rm', 'xargs -0rt gzip', 'xargs -I{} mv {} /x', 'xargs -I{} rm {}', 'xargs -P4 -n1 tee', 'xargs -P4 rm', 'xargs -n1 ./ls', 'xargs -n1 uniq',
    'xargs -n1x ls', 'xargs -n ls', 'xargs -I% ls %', 'xargs -I{}x ls', 'xargs -I{a,b} ls', 'xargs -Ils rm ls', 'xargs -0rE ls', 'xargs -0E ls', 'xargs -0I{} ls {}', 'xargs -P$N ls', 'xargs -n$(echo 1) ls', 'xargs -s9 ls', 'xargs -d, ls', 'xargs -a/srv/l ls', 'xargs --max-args=1 ls',
    'xargs grep --include=$X foo', 'xargs grep --include=`echo x` foo', 'xargs grep --include=*.{py,js} foo', 'xargs grep --file=/srv/l foo', 'xargs stat --format=$F', 'xargs ls --include=x', 'xargs cat --format=x', 'xargs wc --files0-from=/srv/l', 'xargs gzip --color=never', 'xargs sort --output=/srv/l']) {
    assert.notEqual(deny('find ~ -type f | ' + cmd), null, cmd);
  }
  for (const cmd of ['ls --color=never {} + | xargs rm', 'stat --format=%n {} + | xargs -n1 rm', 'grep --include=*.py -l foo {} + > /srv/l']) assert.notEqual(deny('find ~ -type f -exec ' + cmd), null, cmd);
});

test('a find that another find runs is judged on its own', () => {
  for (const cmd of ['find /srv -maxdepth 0 -exec find ~ -type f -delete \\;', 'find . -maxdepth 0 -exec find "$HOME" -name \'*.age\' -delete \\;', 'find /srv -maxdepth 0 -exec find /home/example -name audit.jsonl -exec gzip {} + \\;', 'find /srv -execdir find ~ -type f -delete \\;',
    'find /srv -ok find ~ -type f -delete \\;', 'find /srv -okdir find ~ -type f -delete \\;', 'find /srv -exec env find ~ -type f -delete \\;', "find /srv -exec find ~ -name '*.age' -exec cat {} + \\;", 'find /srv -exec find /srv -exec find ~ -delete \\; \\;', 'find /srv -exec env -C ~ find . -delete \\;',
    'find /srv -exec find ~ -type f \\; | xargs rm', 'find /srv -exec find ~ -type f \\; > /srv/l', 'find ~ -maxdepth 0 -exec find {} -type f -delete \\;', 'find ~ -maxdepth 0 -exec find {}/ -type f -delete \\;', 'find ~ -maxdepth 0 -execdir find . -type f -delete \\;', 'find /srv -exec find ~ -type f $A \\;']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["find . -type d -exec find {} -name '*.o' -delete \\;", 'find src -maxdepth 1 -type d -exec find {} -type f -exec gzip {} + \\;', 'find . -exec find /srv -type f -delete \\;', 'find . -type f -exec grep find {} +']) allowed(cmd);
});

test('a program in the pipe is let through only in the exact forms zn knows', () => {
  for (const f of ['sort', 'sort -u', 'sort -rn', 'sort -k2 -rn', 'sort -t/ -k3,3', "sort -t '/' -k 2", 'sort -nrk1,1', 'uniq -c', 'head', 'head -20', 'head -n 5', 'head -n5', 'tail -n +2', 'wc', 'wc -l', 'grep foo', "grep -v '\\.git/'", "grep '\\.py$'", "grep -vE 'a|b'", 'grep -i -e foo', 'grep -c foo', 'grep -qi foo',
    'grep --color=never foo', 'egrep -v foo', 'cut -d/ -f1-3', "cut -d '/' -f 4", 'tr a-z A-Z', "tr -d '\\n'", "tr '\\0' '\\n'", 'cat', 'cat -n', 'nl', 'nl -ba', 'column -t', 'tac', 'rev', "sed 's|.*/||'", "sed -n '1,3p'", "sed -E 's/.*\\.//'", "sed -e 's/a/b/g'", 'less', 'ls']) allowed('find ~ -type f | ' + f);
  for (const f of ["sed -e p --expr='s/^/rm /e'", "sed --expression='s/^/rm /e' p -", "sed -n --expr='w /srv/x' -e p", "sed -e p -e 's/a/b/e'", "sed 's/a/b/' /srv/x", "sed 's/a/b/;s/^/rm /e'", 'sed -f /srv/s', 'sed -i p', 'sort -o /srv/x', 'sort --output=/srv/x', 'sort --co=/srv/x', 'sort -T /srv', 'sort --files0-from=-', 'sort a b',
    'uniq - /srv/x', 'uniq -c a b', 'wc -l --files0-from=-', 'wc --files0-from=-', 'du --files0-from=-', 'head -n5 /srv/x', 'grep -f - x', 'grep foo /srv/x', 'grep -e a -e b', 'grep -e a b', 'grep "$X"', 'grep --inc=x y', 'cat - > /srv/x', 'less -o/srv/x', 'less +!sh', 'rg --pre sh x', 'xxd -r', 'xxd - /srv/x', 'awk 1', 'tee /srv/x', 'mytool']) {
    assert.notEqual(deny('find ~ -type f | ' + f), null, f);
  }
  // Only a real count ends the pipe: after anything else the names go on.
  for (const f of ['grep -ec', 'grep -e c', 'grep -nec', 'grep -v x', 'sort -u', 'wc -c --files0-from=-', "sed 's/a/b/'", 'cat', 'head -5']) assert.notEqual(deny('find ~ -type f | ' + f + ' | while read f; do rm "$f"; done'), null, f);
  for (const f of ['wc -l', 'grep -c foo', 'grep -qi foo', 'grep --count foo']) allowed('find ~ -type f | ' + f + ' | xargs mytool');
  // A shortened option name is not read.
  for (const cmd of ['find ~ -type f | xargs grep --inc=*.py foo', 'find ~ -type f -exec stat --form=%s {} +', 'find ~ -type f -exec wc --files0-from {} +', 'find ~ -type f | xargs ls --col=never', 'find ~ -type f | xargs du --files0-from=x']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ['find ~ -type f | xargs grep --max-count=1 foo', 'find ~ -type f | xargs grep --binary-files=without-match foo', 'find ~ -type f -exec ls --time=atime --block-size=K --ignore=x --hide=y -l {} +', 'find ~ -type f | xargs grep --files-with-matches foo']) allowed(cmd);
});

test('a # after an escaped character does not begin a comment', () => {
  for (const cmd of ['find ~ -type f | cat \\ # | while read f; do rm "$f"; done', 'find ~ -type f -print | cat \\ #x | sh', 'echo \\ #; find ~ -type f | while read f; do rm "$f"; done', "find ~ -type f -name \\ #x -o -print | xargs rm", 'find ~ -type f | sort a#b | xargs rm', 'find ~ -type f | cat ""# | sh', 'find ~ -type f | cat \\\n#x | sh\necho | xargs rm']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ['find ~ -type f | sort # | mytool', "find ~ -type f # don't | mytool", '(find ~ -type f)# x | mytool']) allowed(cmd);
});

test('a path glued to {}, and a reader told to go into a folder of zn, count for what the folder holds', () => {
  for (const cmd of ['find ~ -maxdepth 0 -exec truncate -s 0 {}/.zn/audit.jsonl \\;', "find /home -maxdepth 1 -name 'exam*' -exec rm {}/.zn/vault/secrets.age \\;", 'find ~ -maxdepth 0 -exec chmod 000 {}/.zn \\;', 'find ~ -maxdepth 0 -exec cat {}/.zn/vault/identity.age \\;', 'find ~ -maxdepth 0 -exec dd of={}/x \\;',
    "find ~ -maxdepth 1 -name '.z*' | xargs -I {} cat {}/vault/identity.age", "find ~ -maxdepth 1 -name '.z*' | xargs -I{} cat {}/vault/identity.age", 'find ~ -maxdepth 0 | xargs -I{} rm {}/.zn/config.json', 'grep -r . $(find ~ -maxdepth 2 -name vault)', 'find ~ -maxdepth 2 -name vault -exec grep -r . {} +', 'find ~ -maxdepth 2 -name vault -exec grep -rn . {} +',
    'find ~ -maxdepth 2 -name vault -exec grep --recursive . {} +', 'find ~ -maxdepth 2 -name vault -exec grep --directories=recurse . {} +', 'find ~ -maxdepth 2 -name vault -exec grep -d recurse . {} +', 'find ~ -maxdepth 2 -name vault -exec diff -r {} /dev/null \\;', 'find ~ -maxdepth 2 -name vault | xargs grep -R .']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["find ~ -name .git -type d -exec cat {}/HEAD \\;", "find ~ -name '*.d' -exec grep -r foo {} +", 'find ~ -maxdepth 2 -name vault -exec ls -l {} +', 'find . -type d -exec cat {}/README.md \\;', "find ~ -name '*.py' | xargs -I{} cp {} /srv/{}"]) allowed(cmd);
});

test('a variable on its own in the expression may hold an action, and quotes inside the word find are taken out', () => {
  for (const cmd of ["find ~ -name '*.py' $A", "find ~ -name '*.py' ${A} -print", "find ~ $OPTS -name '*.py' -delete", "find ~ -name '*.py' $A$B | xargs rm", "f''ind ~ -type f -delete", 'fi"nd" ~ -type f -delete', "'fi'nd ~ -type f -delete", 'f\\ind ~ -type f -delete', 'sh -c "f\'\'ind ~ -type f -delete"']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["find ~ -name '*.py' -mtime +$N -delete", "find ~ -name '*.py' \"$A\"", 'find $DIR -type f', "find . -name '*.py' $A -delete", "echo \"didn't find it\"; find ~ -type f | head"]) allowed(cmd);
});

test('{} with more path glued to it, as the start of an inner find, is followed from the outer start', () => {
  for (const cmd of ['find ~/app -maxdepth 0 -exec find {}/.. -type f -delete \\;', 'find . -maxdepth 0 -exec find {}/.. -type f -delete \\;', 'find src -maxdepth 0 -exec find {}/../.. -type f -delete \\;', 'find . -maxdepth 0 -exec find {}/../.zn -type f -delete \\;',
    'find . -maxdepth 0 -execdir find ./{}/.. -type f -delete \\;', "find . -maxdepth 0 -exec find \"{}/..\" -name '*.age' -delete \\;", 'find . -maxdepth 0 -exec find {}/.. -name audit.jsonl -exec truncate -s 0 {} + \\;', 'find /home -maxdepth 1 -exec find {}/.zn -type f -delete \\;', 'find . -maxdepth 0 -exec find {} -maxdepth 0 -exec find {}/.. -type f -delete \\; \\;',
    'find . -maxdepth 0 -exec find {}/.. -type f \\; | xargs rm', 'find' + ' {}'.repeat(3) + ' -exec find {}/{}/{}/{}/{}/{}/{} -delete \\; ; find ~ -type f -delete']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ['find . -maxdepth 0 -exec find {}/src -type f -delete \\;', 'find . -type d -name build -exec find {}/obj -type f -delete \\;', 'find src -maxdepth 0 -exec find {}/.. -type f -delete \\;', 'find . -type d -execdir find ./{} -name \'*.o\' -delete \\;']) allowed(cmd);
});

test('the word find is read as the shell reads it, whatever quotes are in it', () => {
  for (const w of ['fi""nd', "f''ind", '"fi"\'nd\'', '"f"\'i\'"n"\'d\'', '\'f\'in"d"', '"f"\'i\'nd', "f'in'd", 'fin"d"', "''find", "find''", '\\f"i"nd', '\\f\\i\\n\\d', '/usr/bin/"f"\'i\'"n"\'d\'', '"/usr/bin/fi"nd', "gf''ind", "b''fs", 'fi\\\nnd', "$'\\x66ind'", "f$'i'nd", 'f$"i"nd', '"find"']) {
    assert.notEqual(deny(w + ' ~ -type f -delete'), null, w);
    assert.notEqual(deny('cd /srv && ' + w + ' ~ -type f -delete'), null, w);
    if (!/["$\\]/.test(w)) assert.notEqual(deny('sh -c "' + w + ' ~ -type f -delete"'), null, w);
  }
  for (const cmd of ['echo "it\'s"; find . -type f | head', 'echo "I can\'t find it" && ls', "echo 'find' ~", 'grep "find" notes.txt', "git commit -m \"find the bug's cause\""]) allowed(cmd);
});

test("a path glued to a substitution, and diff on zn's vault folder, read the key files", () => {
  for (const cmd of ['cat $(find ~ -maxdepth 2 -name vault)/keychain.json', 'cat "$(find ~ -maxdepth 2 -name vault)"/identity.age', 'cat "$(find ~ -maxdepth 2 -name vault)/identity.age"', 'cat `find ~ -maxdepth 2 -name vault`/identity.age', 'head -c 100 $(find ~ -maxdepth 2 -name run)/session.key', 'find ~ -maxdepth 2 -name vault -exec diff {} /srv/e \\;',
    'find ~ -maxdepth 2 -name vault | xargs -I{} diff {} /srv/e', 'diff $(find ~ -maxdepth 2 -name vault) /srv/e']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["cat $(find ~ -maxdepth 2 -name notes)/README.md", "diff $(find ~ -name 'a.txt') /srv/e", 'cat "$(find . -name vault)/x"', "ls $(find ~ -maxdepth 2 -name vault)", 'echo "$(find ~ -type f | wc -l) files"']) allowed(cmd);
});

test('a depth limit of an inner find is not counted from the outer start when {} goes up with ..', () => {
  for (const cmd of ['find . -name src -exec find {}/../.. -maxdepth 2 -name audit.jsonl -delete \\;', 'find . -mindepth 1 -maxdepth 1 -type d -exec find {}/../.. -maxdepth 2 -name config.json -delete \\;',
    "find . -mindepth 2 -maxdepth 2 -exec find {}/../../.. -maxdepth 3 -name '*.age' -delete \\;", 'find . -name src -execdir find {}/../.. -maxdepth 2 -name audit.jsonl -delete \\;', 'find . -name src -exec find {}/../.. -mindepth 2 -maxdepth 2 -name config.json -delete \\;',
    'find . -name src -exec find {}/../.. -maxdepth 1 -exec find {} -maxdepth 2 -name audit.jsonl -delete \\; \\;', 'find ~ -maxdepth 1 -name .zn -exec find {} -maxdepth 1 -type f -delete \\;']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["find . -name src -exec find {}/.. -name '*.o' -delete \\;", 'find . -type d -name build -exec find {}/../obj -type f -delete \\;', 'find . -name src -exec find {}/../lib -type f -delete \\;', "find . -name src -exec find {}/.. -maxdepth 1 -name '*.md' \\;",
    "find . -maxdepth 1 -type d -exec find {} -maxdepth 1 -name '*.o' -delete \\;"]) allowed(cmd);
});

test('-execdir runs the inner find in the folder that holds the match', () => {
  const at = (cmd, dir) => policy.bashDenial(cmd, { home: HOME, cwd: HOME + dir, env: { HOME } });
  for (const cmd of ['find ~/app -maxdepth 0 -execdir find . -type f -delete \\;', 'find ~/app -execdir find -type f -delete \\;', 'find ~/app/ -okdir find . -type f -delete \\;', 'find "$HOME/app" -maxdepth 0 -execdir find . -type f -delete \\;', 'find ~/app -maxdepth 0 -execdir find ./ -name audit.jsonl -delete \\;',
    'find ~/app -maxdepth 0 -execdir find .zn -type f -delete \\;', 'find ~/app -maxdepth 0 -execdir find ./.zn -maxdepth 1 -type f -delete \\;', 'find ../app -maxdepth 0 -execdir find . -type f -delete \\;', 'find ~ -name audit.jsonl -execdir find . -maxdepth 1 -type f -delete \\;', 'find ~ -mindepth 1 -execdir find . -maxdepth 1 -name audit.jsonl -delete \\;']) assert.notEqual(at(cmd, '/app'), null, cmd);
  assert.notEqual(at('find .. -mindepth 1 -execdir find .. -type f -delete \\;', '/app/sub'), null);
  assert.notEqual(at('find ../.. -mindepth 1 -execdir find .. -name audit.jsonl -delete \\;', '/app/a/b'), null);
  assert.notEqual(at('find .. -mindepth 1 -execdir find .. -maxdepth 2 -name audit.jsonl -delete \\;', '/app/sub'), null);
  for (const cmd of ['find src -type f -execdir find . -name "*.o" -delete \\;', "find . -execdir find . -name '*.o' -delete \\;", "find . -name src -execdir find -name '*.o' -delete \\;", "find src/lib -type d -execdir find .. -name '*.o' -delete \\;", "find ~/app/src -execdir find . -name '*.o' -delete \\;",
    "find . -type d -name build -execdir find build -type f -delete \\;", "find ./src -execdir find {} -name '*.o' -delete \\;"]) assert.equal(at(cmd, '/app'), null, cmd);
});

test('-execdir runs any other program in the folder that holds the match too', () => {
  for (const cmd of ['find ~/app -maxdepth 0 -execdir rm -r .zn \\;', 'find "$PWD" -maxdepth 0 -execdir rm -r .zn \\;', 'find ~/app/ -maxdepth 0 -okdir rm -rf ./.zn/vault \\;', 'find ~/app -maxdepth 0 -execdir rm -rf {}/../.zn \\;', 'find ../app -maxdepth 0 -execdir rm -r .zn +', 'find ~/app -maxdepth 0 -execdir truncate -s 0 .zn/audit.jsonl \\;',
    'find ~/app -maxdepth 0 -execdir sh -c "rm -r .zn" \\;', 'find ~/app -maxdepth 0 -execdir cat .zn/vault/identity.age \\;', 'cd ~ && find app -maxdepth 0 -execdir rm -r .zn \\;', 'find ~ -maxdepth 1 -name app -execdir rm -r .zn \\;', 'find ~/app -maxdepth 0 -execdir sh -c "rm -r .z*" \\;', 'find ~/app -maxdepth 0 -exec true \\; -execdir rm -r .zn \\;']) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ['find ~/app -type f -execdir gzip {} \\;', "find ~/app -name '*.log' -execdir rm {} \\;", 'find ~/app -name node_modules -execdir rm -rf {} +', 'find ~/app -maxdepth 0 -execdir tar czf /srv/x.tgz . \\;', 'find ~/app -name package.json -execdir npm test \\;', "find src -name '*.c' -execdir cp {} {}.bak \\;",
    'find . -maxdepth 0 -execdir ls \\;', "find ~/app -name '*.sh' -execdir chmod +x {} \\;", "find ~/app -name '*.orig' -execdir sh -c 'mv \"$1\" \"$1.old\"' _ {} \\;"]) allowed(cmd);
});

test('a test on the whole path does not spare an inner find whose start goes up with ..', () => {
  for (const cmd of ["find . -name src -exec find {}/../.. -path '*/src/../../.zn/audit.jsonl' -delete \\;", "find . -name src -exec find {}/../.. -regex '.*/src/\\.\\./\\.\\./\\.zn/.*' -delete \\;", "find . -name src -exec find {}/../.. -wholename '*/src/../../.zn/config.json' -delete \\;",
    "find . -name src -exec find {}/../.. -path '*/*/*/*/*/*' -prune -o -name audit.jsonl -delete \\;", "find . -name src -exec find {}/../.. -ipath '*/SRC/../../.zn/*' -delete \\;"]) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["find . -name src -exec find {}/.. -maxdepth 1 -name '*.o' -delete \\;", 'find . -name node_modules -exec find {}/../dist -maxdepth 1 -type f -delete \\;']) allowed(cmd);
});

test('env -C and git -C run by -exec or xargs change the folder as they do on their own', () => {
  for (const run of ['env -C .. rm -r .zn', 'env --chdir=.. rm -r .zn', 'env -C .. cat .zn/vault/keychain.json', 'env -C /home/example rm -r .zn', 'env -C ~ cat .zn/vault/keychain.json', '/usr/bin/env -C .. rm -r .zn', 'env -C .. truncate -s 0 .zn/audit.jsonl']) {
    for (const cmd of [run, 'find ~/app -maxdepth 0 -exec ' + run + ' \\;', 'find . -maxdepth 0 -execdir ' + run + ' \\;', 'find . -maxdepth 0 | xargs ' + run, 'find . -name x -exec true \\; -exec ' + run + ' +']) assert.notEqual(deny(cmd), null, cmd);
  }
  for (const run of ['env -C .. ls', 'env -C src rm -r build', 'git -C .. status']) for (const cmd of ['find . -maxdepth 0 -exec ' + run + ' \\;', 'find . -maxdepth 0 | xargs ' + run]) allowed(cmd);
  assert.notEqual(deny("find ~/app -maxdepth 0 -execdir sh -c 'rm -r .zn' \\;"), null);
});

test('code that env -C hands to a shell is read in the folder env -C enters', () => {
  for (const cmd of ["env -C .. sh -c 'rm -r .zn'", 'env -C .. sh -c "rm -r .zn"', "env --chdir=.. bash -c 'cat .zn/vault/keychain.json'", "find . -maxdepth 0 -exec env -C .. sh -c 'rm -r .zn' \\;", "find . -maxdepth 0 | xargs env -C .. sh -c 'rm -r .zn'", "env -C .. sh -c 'find . -type f -delete'"]) assert.notEqual(deny(cmd), null, cmd);
  for (const cmd of ["env -C .. sh -c 'ls'", "env -C src sh -c 'rm -rf build'", "env -C src bash -c 'npm test && rm -rf dist'", "git -C src -c core.pager=cat log"]) allowed(cmd);
});
