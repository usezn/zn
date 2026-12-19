'use strict';

// zn-gate canary create | status | remove (lib/canary-cli.js), run in-process with an injected home: the CLI resolves
// the account home from the operating-system user, not from HOME, so a spawned test would write to the real home.
// Spawned runs below only cover paths that refuse before anything is written. Every folder is temporary. The values are
// fictitious (they carry the text canary_example). Checked: exit codes, plain messages, missing and read-only folders,
// and that no canary value reaches stdout, stderr or any file other than the canary file and its record.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const canaryCli = require('../lib/canary-cli');
const { tempDir } = require('./helpers/tmp');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const CAN_CHMOD = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0;
const SKIP_RO = CAN_CHMOD ? false : 'needs a POSIX user that is not root (chmod has no effect otherwise)';

function runCli(home, args, env = {}) {
  const out = [];
  const err = [];
  const io = {
    home,
    env,
    ancestry: () => null,
    stdout: { write: (s) => { out.push(String(s)); } },
    stderr: { write: (s) => { err.push(String(s)); } },
  };
  const rc = canaryCli.run(args, io);
  return { rc, stdout: out.join(''), stderr: err.join(''), home };
}

function fixture(t) {
  return tempDir(t, 'zn-canary-cli-');
}

function canaryFile(home) {
  return path.join(home, 'zn-canary', 'credentials.env');
}

function recordValues(home) {
  return JSON.parse(fs.readFileSync(path.join(home, '.zn', 'canary.json'), 'utf8')).values;
}

function created(t) {
  const home = fixture(t);
  const r = runCli(home, ['create']);
  assert.equal(r.rc, 0, r.stderr);
  return { home, values: recordValues(home) };
}

/* Every file under dir, as forward-slash paths relative to dir, sorted. */
function listFiles(dir, base = dir) {
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) found.push(...listFiles(full, base));
    else found.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return found.sort();
}

function assertNoValue(text, values, label) {
  assert.ok(values.length > 0, label + ': there must be values to look for');
  for (const v of values) assert.ok(!text.includes(v), label + ' prints a canary value');
}

test('create writes the default canary file and its record, exit 0, plain message, no value printed', (t) => {
  const home = fixture(t);
  const r = runCli(home, ['create']);
  assert.equal(r.rc, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout.split('\n')[0], 'Canary file written: ' + canaryFile(home));
  assert.match(r.stdout, /Every value in it is fake\./);
  const values = recordValues(home);
  assert.equal(values.length, 4);
  const file = fs.readFileSync(canaryFile(home), 'utf8');
  for (const v of values) assert.ok(file.includes(v), 'the file holds every recorded value');
  assertNoValue(r.stdout + r.stderr, values, 'create');
});

test('a second create while a canary is set up exits 2 and leaves the first file as it was', (t) => {
  const { home, values } = created(t);
  const before = fs.readFileSync(canaryFile(home), 'utf8');
  const other = path.join(home, 'other-canary', 'credentials.env');
  const r = runCli(home, ['create', '--path', other]);
  assert.equal(r.rc, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^zn-gate canary: a canary file is already set up\. Run "zn-gate canary remove" first/);
  assert.equal(fs.readFileSync(canaryFile(home), 'utf8'), before);
  assert.ok(!fs.existsSync(path.join(home, 'other-canary')));
  assertNoValue(r.stdout + r.stderr, values, 'second create');
});

test('create refuses a file whose name and folder do not say canary, exit 2, and writes nothing', (t) => {
  const home = fixture(t);
  const target = path.join(home, 'project', 'credentials.env');
  const r = runCli(home, ['create', '--path', target]);
  assert.equal(r.rc, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /must contain "canary", so a normal file is never mistaken for it\./);
  assert.ok(!fs.existsSync(path.join(home, 'project')));
  assert.ok(!fs.existsSync(path.join(home, '.zn')));
});

test('create refuses to overwrite an existing file, exit 2, and keeps its content', (t) => {
  const home = fixture(t);
  const target = path.join(home, 'canary', 'credentials.env');
  fs.mkdirSync(path.dirname(target));
  fs.writeFileSync(target, 'USER_DATA=keep\n');
  const r = runCli(home, ['create', '--path', target]);
  assert.equal(r.rc, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /already exists, so nothing was written\. Choose another --path\./);
  assert.equal(fs.readFileSync(target, 'utf8'), 'USER_DATA=keep\n');
  assert.ok(!fs.existsSync(path.join(home, '.zn')));
});

test('create with --path makes the missing folders; remove takes back only the empty ones', (t) => {
  const home = fixture(t);
  const target = path.join(home, 'work', 'a', 'canary-creds.env');
  const r = runCli(home, ['create', '--path', target]);
  assert.equal(r.rc, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'Canary file written: ' + target);
  fs.writeFileSync(path.join(home, 'work', 'a', 'notes.txt'), 'keep\n');
  const rm = runCli(home, ['remove']);
  assert.equal(rm.rc, 0, rm.stderr);
  assert.equal(rm.stdout, 'Canary file removed.\n');
  assert.ok(!fs.existsSync(target));
  assert.equal(fs.readFileSync(path.join(home, 'work', 'a', 'notes.txt'), 'utf8'), 'keep\n');
  assert.ok(fs.existsSync(path.join(home, 'work')), 'a folder that still holds a user file is kept');
});

test('remove after create takes back the default canary folder and clears the record, exit 0', (t) => {
  const { home, values } = created(t);
  const r = runCli(home, ['remove']);
  assert.equal(r.rc, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, 'Canary file removed.\n');
  assert.ok(!fs.existsSync(canaryFile(home)));
  assert.ok(!fs.existsSync(path.join(home, 'zn-canary')));
  assert.ok(!fs.existsSync(path.join(home, '.zn', 'canary.json')));
  assertNoValue(r.stdout + r.stderr, values, 'remove');
});

test('remove after the canary file was deleted by hand still clears the record, exit 0', (t) => {
  const { home } = created(t);
  fs.unlinkSync(canaryFile(home));
  const r = runCli(home, ['remove']);
  assert.equal(r.rc, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home, '.zn', 'canary.json')));
});

test('remove leaves a file that is no longer the canary alone, and says so on stdout', (t) => {
  const { home } = created(t);
  fs.writeFileSync(canaryFile(home), 'MY_OWN_FILE=1\n');
  const r = runCli(home, ['remove']);
  assert.equal(r.rc, 0, r.stderr);
  assert.match(r.stdout, /^Left .* alone: it is no longer the canary file zn created\.\n/);
  assert.equal(fs.readFileSync(canaryFile(home), 'utf8'), 'MY_OWN_FILE=1\n');
});

test('status after create names the file and reports the check as off until config turns it on', (t) => {
  const { home, values } = created(t);
  const r = runCli(home, ['status']);
  assert.equal(r.rc, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'Canary file: ' + canaryFile(home));
  assert.match(r.stdout, /^Check: off \(set "canaryCredentials": true under "hooks" in ~\/\.zn\/config\.json\)$/m);
  assertNoValue(r.stdout + r.stderr, values, 'status');
});

test('status with a canary file deleted by hand marks it missing, exit 0', (t) => {
  const { home } = created(t);
  fs.unlinkSync(canaryFile(home));
  const r = runCli(home, ['status']);
  assert.equal(r.rc, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'Canary file: ' + canaryFile(home) + ' (missing)');
});

test('status with no record says none is set up, exit 0', (t) => {
  const r = runCli(fixture(t), ['status']);
  assert.equal(r.rc, 0);
  assert.equal(r.stdout, 'No canary file is set up. Create one with: zn-gate canary create\n');
  assert.equal(r.stderr, '');
});

test('status with an unreadable record exits 1 with a plain message and prints no value', (t) => {
  const { home, values } = created(t);
  fs.writeFileSync(path.join(home, '.zn', 'canary.json'), '{not json');
  const r = runCli(home, ['status']);
  assert.equal(r.rc, 1);
  assert.match(r.stdout, /^The canary record cannot be read, so no canary is being watched\. /);
  assert.equal(r.stderr, '');
  assertNoValue(r.stdout + r.stderr, values, 'status with a bad record');
});

test('remove with no record says none is set up, exit 0', (t) => {
  const r = runCli(fixture(t), ['remove']);
  assert.equal(r.rc, 0);
  assert.equal(r.stdout, 'No canary file is set up.\n');
});

test('unknown or extra arguments exit 2 with usage on stderr and nothing on stdout', (t) => {
  const home = fixture(t);
  for (const args of [[], ['bogus'], ['status', 'extra'], ['remove', 'extra']]) {
    const r = runCli(home, args);
    assert.equal(r.rc, 2, JSON.stringify(args));
    assert.equal(r.stdout, '', JSON.stringify(args));
    assert.match(r.stderr, /^usage: zn-gate canary create \[--path FILE\] \| zn-gate canary status \| zn-gate canary remove\n$/, JSON.stringify(args));
  }
});

test('an unknown create argument exits 2 and shows control characters as ?', (t) => {
  const r = runCli(fixture(t), ['create', '--bogus\u001b[31m']);
  assert.equal(r.rc, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^zn-gate canary: unknown argument "--bogus\?\[31m"\.\n/);
  assert.ok(!r.stderr.includes('\u001b'), 'no raw escape reaches the terminal');
});

test('create, status and remove refuse to run from an agent and write nothing', (t) => {
  const home = fixture(t);
  for (const sub of ['create', 'status', 'remove']) {
    const r = runCli(home, [sub], { CLAUDECODE: '1' });
    assert.equal(r.rc, 1, sub);
    assert.equal(r.stdout, '', sub);
    assert.match(r.stderr, /must be run by you in your own terminal, not by an AI agent/, sub);
  }
  assert.deepEqual(listFiles(home), []);
});

test('the CLI entry: usage error is exit 2 with usage on stderr only', (t) => {
  const home = fixture(t);
  const env = { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home };
  delete env.ZN_STATS;
  const r = spawnSync(process.execPath, [CLI, 'canary', 'bogus'], { encoding: 'utf8', env });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^usage: zn-gate canary create/);
});

test('the CLI entry: canary create from an agent exits 1, prints nothing on stdout and writes no file', (t) => {
  const home = fixture(t);
  // The agent variable is set on purpose; a spawned process also looks at its parents, and any of them may refuse too.
  const env = { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home, CLAUDECODE: '1' };
  delete env.ZN_STATS;
  const r = spawnSync(process.execPath, [CLI, 'canary', 'create'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^zn-gate canary: /);
  assert.deepEqual(listFiles(home), []);
});

test('only the canary file and its record hold the values; no other file, log or output does', (t) => {
  const { home, values } = created(t);
  const status = runCli(home, ['status']);
  const files = listFiles(home);
  assert.deepEqual(files, ['.zn/canary.json', 'zn-canary/credentials.env']);
  for (const rel of files) {
    const text = fs.readFileSync(path.join(home, rel), 'utf8');
    const holds = values.filter((v) => text.includes(v));
    if (rel === 'zn-canary/credentials.env' || rel === '.zn/canary.json') assert.equal(holds.length, values.length, rel);
    else assert.deepEqual(holds, [], rel);
  }
  assertNoValue(status.stdout + status.stderr, values, 'status');
});

test('create in a read-only folder writes no file and no record', { skip: SKIP_RO }, (t) => {
  const home = fixture(t);
  const ro = path.join(home, 'readonly');
  fs.mkdirSync(ro);
  fs.chmodSync(ro, 0o500);
  try {
    try {
      runCli(home, ['create', '--path', path.join(ro, 'canary', 'credentials.env')]);
    } catch (_) {
      // the next test checks the message; here only that nothing is written
    }
    assert.ok(!fs.existsSync(path.join(ro, 'canary')));
    assert.ok(!fs.existsSync(path.join(home, '.zn', 'canary.json')));
  } finally {
    fs.chmodSync(ro, 0o700);
  }
});

test('create in a read-only folder exits 2 with a plain message', { skip: SKIP_RO }, (t) => {
  const home = fixture(t);
  const ro = path.join(home, 'readonly');
  fs.mkdirSync(ro);
  fs.chmodSync(ro, 0o500);
  try {
    const r = runCli(home, ['create', '--path', path.join(ro, 'canary', 'credentials.env')]);
    assert.equal(r.rc, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^zn-gate canary: /);
    assert.ok(!r.stderr.includes('    at '), 'no stack trace');
  } finally {
    fs.chmodSync(ro, 0o700);
  }
});

test('remove in a folder it cannot change exits 1, keeps the record and the file', { skip: SKIP_RO }, (t) => {
  const { home, values } = created(t);
  const dir = path.join(home, 'zn-canary');
  fs.chmodSync(dir, 0o500);
  try {
    const r = runCli(home, ['remove']);
    assert.equal(r.rc, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^zn-gate canary: could not delete .*\. The record was kept; fix the permissions and run "zn-gate canary remove" again\.\n$/);
    assert.ok(fs.existsSync(path.join(home, '.zn', 'canary.json')));
    assert.ok(fs.existsSync(canaryFile(home)));
    assertNoValue(r.stdout + r.stderr, values, 'failed remove');
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});

test('create that cannot write its record removes the canary file it just wrote', { skip: SKIP_RO }, (t) => {
  const home = fixture(t);
  const zn = path.join(home, '.zn');
  fs.mkdirSync(zn, { recursive: true });
  fs.chmodSync(zn, 0o500);
  const target = path.join(home, 'canary-new', 'credentials.env');
  try {
    const r = runCli(home, ['create', '--path', target]);
    assert.equal(r.rc, 2);
    assert.match(r.stderr, /^zn-gate canary: .*No canary was set up\.\n$/);
    assert.ok(!r.stderr.includes('    at '), 'no stack trace');
    assert.ok(!fs.existsSync(target), 'the canary file is removed again');
    assert.ok(!fs.existsSync(path.join(home, 'canary-new')), 'the folder it made is removed again');
  } finally {
    fs.chmodSync(zn, 0o700);
  }
});
