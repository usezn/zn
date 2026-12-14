'use strict';

// Auto-allow (lib/hooks/auto-allow.js): spellings of one read-only command that must NOT be auto-allowed, and the plain
// spellings that must be. Static checks only: the classifier reads the file system, nothing here runs a command.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const autoAllow = require('../lib/hooks/auto-allow');
const { tempDir } = require('./helpers/tmp');

const BIN = fs.existsSync('/usr/bin/ls') ? '/usr/bin/' : '/bin/';
const HAVE_BIN = fs.existsSync(BIN + 'ls');
// Per program: on macOS ls and cat are in /bin, but head, tail, diff, wc and stat only in /usr/bin.
const binOf = (name) => [BIN, '/usr/bin/', '/bin/'].find((d) => fs.existsSync(d + name)) || BIN;
const withBin = (c) => c.replace(/^(ls|pwd|cat|head|tail|wc|stat|diff|grep|egrep|fgrep|echo)(?=[ \t]|$)/, (p) => binOf(p) + p);

function project(t) {
  const base = tempDir(t, 'zn-spell-');
  const cwd = path.join(base, 'proj');
  fs.mkdirSync(path.join(cwd, 'sub'), { recursive: true });
  for (const [f, body] of [['a.txt', 'hello\n'], ['b.txt', 'hello2\n'], ['sub/c.txt', 'c\n']]) fs.writeFileSync(path.join(cwd, f), body);
  fs.writeFileSync(path.join(cwd, '.env'), 'API_KEY=not-a-real-value\n');
  fs.writeFileSync(path.join(base, 'outside.txt'), 'out\n');
  return { base, cwd };
}

const skip = HAVE_BIN ? false : 'no /bin or /usr/bin programs on this system';

test('plain read-only spellings are auto-allowed', { skip }, (t) => {
  const { cwd } = project(t);
  for (const c of ['ls -l', 'ls -l sub', 'ls --color', 'cat -A a.txt', 'cat --show-all a.txt', 'head -n5 a.txt', 'head -qn1 a.txt b.txt', 'head --lines=5 a.txt',
    'tail -n +2 a.txt', 'wc -L a.txt', 'stat -L a.txt', 'diff -U3 a.txt b.txt', 'diff --unified=3 a.txt b.txt', 'grep -iA2 hello a.txt', 'grep --max-count=1 hello a.txt',
    'echo -n hi', "ls 'a.txt'", 'ls "a.txt"', 'ls\ta.txt', 'cat sub/./c.txt']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), true, c);
  }
});

test('options that write, follow, execute or read another file are not auto-allowed, spelled in full, abbreviated or clustered', { skip }, (t) => {
  const { cwd } = project(t);
  for (const c of [
    // GNU long-option prefixes of an allowed option, and options of the tools that are not on the list
    'ls --al a.txt', 'cat --show a.txt', 'head --lin=5 a.txt', 'grep --max hello a.txt', 'diff --unified a.txt b.txt', 'ls --color=always', 'grep --color=always hello a.txt',
    'tail -f a.txt', 'tail -F a.txt', 'tail -5f a.txt', 'tail --follow a.txt', 'tail --pid=1 a.txt', 'tail -s 1 a.txt',
    'wc --files0-from=a.txt', 'wc --total=always a.txt', 'stat -f a.txt', 'stat -c %n a.txt', 'stat --printf=x a.txt',
    'diff -L x a.txt b.txt', 'diff -l a.txt b.txt', 'diff -e a.txt b.txt', 'diff -x a a.txt b.txt', 'diff --to-file=a.txt b.txt', 'diff -r sub sub',
    'grep -r hello .', 'grep -R hello .', 'grep -f a.txt b.txt', 'grep -e hello a.txt', 'grep -P hello a.txt', 'grep -d recurse hello a.txt', 'grep -D skip hello a.txt',
    'grep --exclude-from=a.txt hello b.txt', 'grep hello', 'grep -- hello a.txt', 'ls -R', 'ls -w 5', 'ls -I x', 'ls -D', 'ls -f', 'cat -l a.txt', 'echo --help', 'echo --version',
  ]) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
});

test('shell syntax around a read-only command is not auto-allowed: redirects, substitutions, here-strings, separators, expansions, odd white space', { skip }, (t) => {
  const { cwd } = project(t);
  for (const c of [
    'ls a.txt >x', 'ls a.txt > x', 'ls a.txt >>x', 'ls 2>x', 'ls a.txt <b.txt', 'ls $(id)', 'ls `id`', 'ls a.txt <<< hi', 'ls a.txt; id', 'ls a.txt && id', 'ls a.txt || id', 'ls a.txt | cat',
    'ls a.txt &', 'ls (a)', 'ls a.txt #x', 'ls a\\ b', 'ls !a', 'ls "!a"', 'ls "a$HOME"', 'ls $HOME', 'ls ${HOME}', 'ls *', 'ls a.t?t', 'ls [a].txt', 'ls {a,b}.txt', 'ls ~', 'ls "~"',
    'ls a.txt\nb.txt', 'ls a.txt\rb.txt', 'ls a.txt\u000bb.txt', 'ls a.txt\u0000b', "ls 'a.txt\nb'", 'ls a.txt', 'ls a.txt b.txt', 'ls  a.txt',
    'FOO=1 ls a.txt', 'LD_PRELOAD=x ls a.txt',
  ]) {
    const cmd = /^(FOO=1|LD_PRELOAD=x) /.test(c) ? c.replace(/ ls/, ' ' + BIN + 'ls') : withBin(c);
    assert.equal(autoAllow.isReadOnlyCommand(cmd, cwd), false, JSON.stringify(c));
  }
});

test('the program must be exactly /bin/<name> or /usr/bin/<name>: no trailing slash, prefix, case variant, quote or other program', { skip }, (t) => {
  const { cwd } = project(t);
  for (const c of ['/bin/ls/ a.txt', '/bin/LS a.txt', '/BIN/ls a.txt', '/Bin/ls a.txt', '//bin/ls a.txt', '/usr//bin/ls a.txt', '/./bin/ls a.txt', '/usr/bin/../bin/ls a.txt',
    '/usr/local/bin/ls a.txt', '/bin/ls.exe a.txt', '"/bin/ls" a.txt', "'/bin/ls' a.txt", '/bin/l"s" a.txt', 'ls a.txt', '/bin/sh -c ls', '/bin/env ls', '/bin/xargs ls',
    '/bin/find .', '/bin/sed p a.txt', '/bin/sort a.txt', '/bin/tee x']) {
    assert.equal(autoAllow.isReadOnlyCommand(c, cwd), false, c);
  }
});

test('paths that leave the project or reach a hidden file are not auto-allowed', { skip }, (t) => {
  const { base, cwd } = project(t);
  try {
    fs.symlinkSync(path.join(base, 'outside.txt'), path.join(cwd, 'lnk-out'));
    fs.symlinkSync(base, path.join(cwd, 'lnk-dir'));
    fs.symlinkSync('.env', path.join(cwd, 'lnk-env'));
  } catch (e) { t.skip('symlinks are not available: ' + e.code); return; }
  for (const c of ['ls ..', 'ls ../proj', 'ls /etc', 'cat lnk-out', 'cat lnk-dir/outside.txt', 'ls lnk-dir', 'ls lnk-dir/', 'cat lnk-env', 'cat sub/../a.txt', 'cat .env', 'cat .ENV', 'cat .Env']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
  }
});

// Names the secret-looking list must know: state and variable files, service-account keys, wallets, kubeconfig, htpasswd,
// Java keystores and password-manager databases. Fictitious files with braces in them; nothing is ever read.
test('a secret-looking file name (state files, service-account keys, wallets, keystores, password databases) gets no auto-allow', { skip }, (t) => {
  const { cwd } = project(t);
  const names = ['terraform.tfstate', 'terraform.tfstate.backup', 'service-account.json', 'my_service_account_key.json', 'wallet.dat', 'wallet.json',
    'terraform.tfvars', 'prod.auto.tfvars', 'kubeconfig', 'my-kubeconfig.yaml', 'htpasswd', 'keystore.jks', 'app.keystore', 'vault.kdbx', 'Passwords.KDBX',
    'old.kdb', 'main.opvault', 'export.1pif', 'login.keychain'];
  for (const f of names) {
    fs.writeFileSync(path.join(cwd, f), '{}\n');
    for (const cmd of ['cat', 'head', 'tail', 'wc', 'stat']) assert.equal(autoAllow.isReadOnlyCommand(withBin(cmd + ' ' + f), cwd), false, cmd + ' ' + f);
  }
  // A missing file of that name is refused too, and so is a name inside a folder.
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat missing.tfstate'), cwd), false);
  fs.mkdirSync(path.join(cwd, 'infra'));
  fs.writeFileSync(path.join(cwd, 'infra', 'prod.tfvars'), '{}\n');
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat infra/prod.tfvars'), cwd), false);
  // Plain names that merely look similar stay allowed.
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat a.txt'), cwd), true);
  fs.writeFileSync(path.join(cwd, 'main.tf'), '{}\n');
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat main.tf'), cwd), true);
});

test('ls never lists hidden names: -a, -A and --all, alone or in a cluster, ask', { skip }, (t) => {
  const { cwd } = project(t);
  for (const c of ['ls -a', 'ls -A', 'ls --all', 'ls --almost-all', 'ls -la', 'ls -al', 'ls -lA', 'ls -Al', 'ls -lah', 'ls -1a', 'ls -a sub', 'ls -a .', 'ls -l -a', 'ls -l --all']) {
    assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
  }
  for (const c of ['ls -l', 'ls -lh', 'ls -1', 'ls sub']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), true, c);
});
