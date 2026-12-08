'use strict';

// The hook policy reads ${IFS} and $IFS as the spaces they stand for, and a glob in the directory part of a path that
// names zn's own folder (~/.z*/config.json) as that folder. Fictitious strings only: nothing here is run.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/hooks/policy');
const destructive = require('../lib/destructive');

// A host-absolute home: path.resolve('/home/u') is /home/u on Linux and macOS and <current drive>:\home\u on Windows, where
// a drive-less '/home/u' would not share a root with the pattern the glob check resolves against the working folder.
const HOME = require('node:path').resolve('/home/u');
const opts = () => ({ home: HOME, cwd: require('node:path').join(HOME, 'proj'), env: { HOME }, destructiveRules: destructive.DEFAULT_RULES });
const denied = (cmd) => Boolean(policy.bashDenial(cmd, opts()));

test('${IFS} and $IFS between words do not hide a write to the vault folder', () => {
  const blocked = [
    'tee${IFS}~/.zn/config.json',
    'tee$IFS~/.zn/config.json',
    'tee${IFS:0:1}~/.zn/config.json',
    'echo x | tee${IFS}~/.zn/config.json',
    'echo${IFS}x${IFS}>${IFS}~/.zn/config.json',
    'rm${IFS}~/.zn/config.json',
    'cp${IFS}x${IFS}~/.zn/config.json',
    'sh -c "tee${IFS}~/.zn/config.json"',
  ];
  for (const c of blocked) assert.equal(denied(c), true, c);
});

test('${IFS} between words of an ordinary command stays allowed', () => {
  const allowed = [
    'ls${IFS}-la',
    'echo${IFS}hi > out.txt',
    'tee${IFS}out.txt',
    'cp${IFS}a${IFS}b',
    'cat${IFS}README.md',
    'echo ${IFS}',
    'echo "$IFS"',
    'IFS=, read -r a b',
  ];
  for (const c of allowed) assert.equal(denied(c), false, c);
});

test('a glob in the directory part of a vault path is read as that folder', () => {
  const blocked = [
    'echo x > ~/.z*/config.json',
    'echo x > ~/.z?/config.json',
    'echo x > ~/.[z]n/config.json',
    'echo x > ~/.z[a-z]/config.json',
    'echo x > ~/.?n/config.json',
    'echo x > ~/.zn*/config.json',
    'tee ~/.z*/config.json',
    'rm ~/.z*/config.json',
  ];
  for (const c of blocked) assert.equal(denied(c), true, c);
});

test('a glob that cannot name the vault folder stays allowed', () => {
  const allowed = [
    'echo x > ~/proj/*/config.json',
    'echo x > ~/.local*/a.txt',
    'echo x > ./z*/config.json',
    'echo x > ~/work/.z*/config.json',
    'cat ~/.zshrc',
    'ls ~/proj/*/src',
  ];
  for (const c of allowed) assert.equal(denied(c), false, c);
});

test('a ${IFS} or caret reading that reaches a limit is refused, not allowed', () => {
  const nest = (prefix, sep, depth) => {
    let cmd = 'echo hi';
    for (let i = 0; i < depth; i++) cmd = prefix + sep + '-c' + sep + JSON.stringify(cmd);
    return cmd;
  };
  destructive.withPlatform('win32', () => {
    for (const [prefix, sep] of [['sh', '${IFS}'], ['s^h', ' ']]) {
      const r = destructive.checkCommand(nest(prefix, sep, 4));
      assert.equal(r.verdict, 'block', prefix);
      assert.equal(r.rule, 'destructive:too_many_commands', prefix);
      assert.equal(destructive.checkCommand(nest(prefix, sep, 2)).verdict, 'allow', prefix);
    }
  });
});

test('a caret is an escape only for cmd: on POSIX a name with a caret is another program', () => {
  const caret = 'r^m -rf /';
  destructive.withPlatform('linux', () => {
    assert.equal(destructive.checkCommand(caret).verdict, 'allow');
    assert.equal(destructive.checkCommand('./r^m -rf /').verdict, 'allow');
  });
  destructive.withPlatform('win32', () => {
    assert.equal(destructive.checkCommand(caret).verdict, 'block');
  });
  destructive.withPlatform('linux', () => {
    assert.equal(destructive.checkCommand('cmd /c "r^m -rf /"').verdict, 'block');
  });
});

test('many brace words on one line spend a shared budget and are refused; ordinary braces stay allowed', () => {
  const many = 'echo ' + Array.from({ length: 1500 }, (_, i) => '{a' + i + ',b,c}').join(' ');
  const r = destructive.checkCommand(many);
  assert.equal(r.verdict, 'block');
  assert.equal(r.rule, 'destructive:too_many_commands');
  for (const ok of ['echo {a,b,c}', 'mkdir -p src/{lib,test}', 'ls {a,b}/{c,d}', 'cp file{,.bak}']) {
    assert.equal(destructive.checkCommand(ok).verdict, 'allow', ok);
  }
  // the count starts again for every line
  assert.equal(destructive.checkCommand('echo {a,b,c}').verdict, 'allow');
});

test('-EncodedCommand is read in every form PowerShell accepts: any prefix of the name, -ec, and a slash', () => {
  const b64 = (s) => Buffer.from(s, 'utf16le').toString('base64');
  const bad = b64('rm -rf /');
  for (const flag of ['-e', '-en', '-enc', '-EncodedCommand', '-ec', '/e', '/en', '/ec', '/enc', '/EncodedCommand', '-ENCODEDC']) {
    const r = destructive.checkCommand('pwsh ' + flag + ' ' + bad);
    assert.equal(r.verdict, 'block', flag);
    assert.equal(r.rule, 'destructive:rm_root_home', flag);
  }
  // not the flag: other options and a word that is not a prefix of the name
  for (const flag of ['-ex', '-encx', '-x', '/x']) {
    assert.equal(destructive.checkCommand('pwsh ' + flag + ' ' + bad).verdict, 'allow', flag);
  }
  assert.equal(destructive.checkCommand('pwsh -en ' + b64('echo hi')).verdict, 'allow');
});

test('a very long slash-heavy word with a caret is checked in linear time', () => {
  for (const word of ['/'.repeat(100000) + '^', 'a/'.repeat(50000) + '^x', '\\'.repeat(100000) + '^']) {
    const t0 = process.hrtime.bigint();
    destructive.withPlatform('linux', () => destructive.checkCommand('echo ' + word));
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 5000, 'took ' + ms + ' ms');
  }
});

test('a glob that names a system folder is read with its trailing slash forms', () => {
  for (const c of ['rm -rf /us*/', 'rm -rf /us*/*', 'chmod -R 777 /e*/', 'rm -rf /us*']) {
    assert.equal(destructive.checkCommand(c).verdict, 'block', c);
  }
  for (const c of ['rm -rf /tmp/*', 'rm -rf /tmp/x*/', 'ls /us*/']) {
    assert.equal(destructive.checkCommand(c).verdict, 'allow', c);
  }
});

test('fdisk and sfdisk are read-only only with exact listing options', () => {
  const blocked = [
    'fdisk -Lalways /dev/sda',
    'fdisk -walways /dev/sda',
    'sfdisk -walways /dev/sda < layout.txt',
    'fdisk /dev/sda',
    'fdisk -l -w always /dev/sda',
    'sfdisk /dev/sda < layout.txt',
  ];
  for (const c of blocked) {
    const r = destructive.checkCommand(c);
    assert.equal(r.verdict, 'block', c);
    assert.equal(r.rule, 'destructive:disk_overwrite', c);
  }
  for (const c of ['fdisk -l /dev/sda', 'sfdisk -d /dev/sda', 'sfdisk --dump /dev/sda', 'fdisk -s /dev/sda', 'sfdisk -F /dev/sda']) {
    assert.equal(destructive.checkCommand(c).verdict, 'allow', c);
  }
});

test('the programs a skipped option value may be are the same list in the Node and Python rules', () => {
  const fixture = require('./fixtures/skipped_programs.json');
  const src = require('../lib/hooks/policy').SKIPPED_PROGRAM_RE.source;
  assert.equal(src, '^(?:' + fixture.alternatives + ')$');
});

test('sgdisk -b / --backup is read-only only when its target is a plain file', () => {
  for (const c of ['sgdisk -b /dev/sdb /dev/sda', 'sgdisk --backup=/dev/sdb /dev/sda', 'sgdisk -b/dev/sdb /dev/sda', 'sgdisk --backup /dev/sdb /dev/sda', 'sgdisk -b /etc/passwd /dev/sda', 'sgdisk -b /dev/sdb']) {
    assert.equal(destructive.checkCommand(c).verdict, 'block', c);
  }
  for (const c of ['sgdisk -b ./table.bak /dev/sda', 'sgdisk --backup=table.bak /dev/sda', 'sgdisk -p /dev/sda']) {
    assert.equal(destructive.checkCommand(c).verdict, 'allow', c);
  }
});
