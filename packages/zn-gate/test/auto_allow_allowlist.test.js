'use strict';

// Auto-allow file-name allowlist (lib/hooks/auto-allow.js): the programs that read file content only get an auto-allow for
// names known to be ordinary source, text or project files. Static checks only; every name here is fictitious and no command runs.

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
const skip = HAVE_BIN ? false : 'no /bin or /usr/bin programs on this system';

const ALLOWED = ['index.js', 'src/app.ts', 'lib/mod.mjs', 'main.py', 'lib.rs', 'main.go', 'Main.java', 'style.css', 'page.html', 'README.md', 'docs/guide.MD', 'notes.txt',
  'package.json', 'package-lock.json', 'tsconfig.json', 'pnpm-workspace.yaml', 'mkdocs.yml', 'tsconfig.build.json', 'Cargo.toml', 'Cargo.lock', 'yarn.lock', 'go.mod', 'go.sum', 'main.tf', 'build.sh',
  'diagram.svg', 'fix.patch', 'LICENSE', 'Makefile', 'Dockerfile', 'CHANGELOG', 'CODEOWNERS', 'CMakeLists.txt'];
const PROMPTED = [
  // unknown or data-like extensions
  'data.bin', 'dump.sql.gz', 'app.log', 'export.csv', 'cache.db', 'store.sqlite', 'notes.docx', 'photo.png', 'archive.zip', 'thing.xyz', 'server.conf', 'settings.ini',
  'app.properties', 'app.cfg', 'build.out', 'x.tmp', 'old.bak', 'config.json.bak', 'app.js.enc', 'settings.json~', 'config.json', 'settings.yaml', 'app.toml', 'config.xml', 'docker-compose.yml', 'compose.yaml', 'my-project-firebase-adminsdk-abc12.json', 'gcp-sa.json', 'ci.yml', 'a.js.', 'a.js:stream',
  // no extension and not on the short list
  'a', 'notes', 'config', 'build', 'Dockerfile.prod', 'README.old', 'LICENSE.private',
  // a secret-looking name still wins over a good extension
  'secrets.json', 'my-token.txt', 'password.md', 'credentials.yaml', 'firebase-adminsdk-x.json', 'serviceaccount.json', 'api-key.json', 'monkey.json', 'private.ts', 'terraform.tfvars', 'service-account.json', 'kubeconfig.yaml', 'wallet.json',
];

test('the allowlist names the ordinary files and refuses everything else', () => {
  for (const n of ALLOWED) assert.equal(autoAllow.plainFileName(n), true, n);
  for (const n of PROMPTED.slice(0, PROMPTED.indexOf('secrets.json')).concat(['', '.js', '.gitignore', 'dir/.hidden.js', 'sub/'])) assert.equal(autoAllow.plainFileName(n), false, n);
});

test('cat, head, tail, diff and grep read ordinary files and ask for anything else', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-allow-');
  for (const n of ALLOWED.concat(PROMPTED)) {
    fs.mkdirSync(path.dirname(path.join(cwd, n)), { recursive: true });
    try { fs.writeFileSync(path.join(cwd, n), 'x\n'); } catch (_) { /* a name this file system cannot hold */ }
  }
  for (const n of ALLOWED) {
    for (const c of ['cat', 'head -n 5', 'tail -n 5']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c + ' ' + n), cwd), true, c + ' ' + n);
    assert.equal(autoAllow.isReadOnlyCommand(withBin('grep -n todo ' + n), cwd), true, 'grep ' + n);
  }
  for (const n of PROMPTED) {
    if (/[:~]/.test(n) && !fs.existsSync(path.join(cwd, n))) continue;
    for (const c of ['cat', 'head -n 5', 'tail -n 5', 'grep -n todo']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c + ' ' + n), cwd), false, c + ' ' + n);
  }
  assert.equal(autoAllow.isReadOnlyCommand(withBin('diff index.js main.py'), cwd), true);
  assert.equal(autoAllow.isReadOnlyCommand(withBin('diff index.js data.bin'), cwd), false);
  assert.equal(autoAllow.isReadOnlyCommand(withBin('diff data.bin index.js'), cwd), false);
  // A missing file of an unknown name asks too; a missing ordinary file stays allowed (it only fails).
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat missing.xyz'), cwd), false);
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat missing.js'), cwd), true);
  // Without a project folder nothing is allowed, whatever the name.
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat data.bin')), false);
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat index.js')), false);
});

test('a symbolic link with an ordinary name to a file with an unknown name asks, and the grep pattern is not a file name', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-allow-');
  fs.writeFileSync(path.join(cwd, 'blob.bin'), 'x\n');
  fs.writeFileSync(path.join(cwd, 'real.js'), 'x\n');
  try { fs.symlinkSync('blob.bin', path.join(cwd, 'looks-fine.js')); fs.symlinkSync('real.js', path.join(cwd, 'alias.js')); } catch (e) { t.skip('symlinks are not available: ' + e.code); return; }
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat looks-fine.js'), cwd), false);
  assert.equal(autoAllow.isReadOnlyCommand(withBin('cat alias.js'), cwd), true);
  // The pattern of grep is free text (it still goes through the secret-looking name check as before).
  assert.equal(autoAllow.isReadOnlyCommand(withBin('grep -n TODO.bin real.js'), cwd), true);
});

test('ls, stat, wc, pwd and echo show names or sizes, not content: the allowlist does not apply, the deny guard still does', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-allow-');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'data.bin'), 'x\n');
  fs.writeFileSync(path.join(cwd, 'terraform.tfstate'), '{}\n');
  for (const c of ['ls src', 'ls data.bin', 'stat data.bin', 'wc -l data.bin', 'pwd', 'echo hi']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), true, c);
  for (const c of ['ls terraform.tfstate', 'stat terraform.tfstate', 'wc -l terraform.tfstate', 'echo .env']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), false, c);
});

test('typical repository: how many of a project file list would still be read without a prompt', { skip }, () => {
  // A representative list of an ordinary repository (fictitious names).
  const repo = ['README.md', 'LICENSE', 'package.json', 'package-lock.json', 'tsconfig.json', 'src/index.ts', 'src/util.ts', 'src/util.test.ts', 'src/styles.css', 'public/index.html',
    'public/logo.png', 'public/favicon.ico', 'docs/guide.md', 'scripts/build.sh', 'Makefile', 'Dockerfile', 'mkdocs.yml', 'migrations/001.sql', 'data/seed.csv', 'logs/app.log'];
  const prompts = repo.filter((n) => !autoAllow.plainFileName(n));
  assert.deepEqual(prompts, ['public/logo.png', 'public/favicon.ico', 'migrations/001.sql', 'data/seed.csv', 'logs/app.log']);
});

test('a Firebase service-account key and any other settings-style file ask for cat, head, tail and grep; known manifests stay allowed', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-allow-');
  for (const n of ['my-project-firebase-adminsdk-abc12.json', 'config.json', 'app-key.json', 'docker-compose.yml', 'compose.yaml']) {
    for (const prog of ['cat', 'head', 'tail', 'grep -n x']) assert.equal(autoAllow.isReadOnlyCommand(withBin(prog + ' ' + n), cwd), false, prog + ' ' + n);
  }
  for (const c of ['cat package.json', 'head tsconfig.json', 'grep -n name package.json', 'tail Cargo.toml']) assert.equal(autoAllow.isReadOnlyCommand(withBin(c), cwd), true, c);
});

test('credential, config and dump file names ask for cat, head, tail and grep; ordinary source and docs stay allowed', { skip }, (t) => {
  const cwd = tempDir(t, 'zn-allow-');
  fs.mkdirSync(path.join(cwd, 'config'));
  fs.mkdirSync(path.join(cwd, 'src'));
  const ask = ['config/database.yml', 'application-prod.yml', 'appsettings.Production.json', 'local.settings.json', 'wp-config.php', 'ormconfig.json', 'oauth.json',
    'gcp-key.json', 'firebase-adminsdk-x.json', 'deploy_rsa', 'authorized_keys', 'pgpass.txt', 'my.p8', 'AuthKey_ABC123.p8', 'logins.json', 'kubeconfig',
    'terraform.tfstate', 'service-account.json', 'dump.sqlite', 'backup.sql', 'my.cnf', 'htpasswd.txt', 'db_dump.sql', 'nightly-backup.tar', 'data.sql.gz',
    'schema.sql', 'config.php', 'settings.php', 'local.php', 'parameters.php', 'database.php', 'config.local.php'];
  const allow = ['README.md', 'src/app.js', 'package.json', 'index.php', 'src/Controller.php'];
  for (const n of ask.concat(allow)) fs.writeFileSync(path.join(cwd, n), 'x\n');
  for (const n of ask) {
    for (const prog of ['cat', 'head', 'tail', 'grep -n x']) assert.equal(autoAllow.isReadOnlyCommand(withBin(prog + ' ' + n), cwd), false, prog + ' ' + n);
  }
  for (const n of allow) assert.equal(autoAllow.isReadOnlyCommand(withBin('cat ' + n), cwd), true, n);
});
