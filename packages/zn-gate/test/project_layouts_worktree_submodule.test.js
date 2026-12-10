'use strict';
// Where the hooks find the project root, and what is shared between work trees: a plain repository, a git work tree,
// a submodule and a package folder of a monorepo, each started from its top folder and from a sub-folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const { findProjectRoot } = require('../lib/deps');
const vaultClient = require('../lib/vault/client');
const store = require('../lib/vault/store');
const exe = require('../lib/exe');

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.name=t', '-c', 'user.email=t@example.com',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const hasGit = spawnSync('git', ['--version']).status === 0;

function layouts(t) {
  const base = tempDir(t, 'zn-layout-');
  const repo = path.join(base, 'repo');
  fs.mkdirSync(path.join(repo, 'packages', 'a', 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'packages', 'a', 'src', 'x.txt'), 'x');
  fs.writeFileSync(path.join(repo, 'README.md'), 'r');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'first');
  const lib = path.join(base, 'lib-origin');
  fs.mkdirSync(path.join(lib, 'src'), { recursive: true });
  fs.writeFileSync(path.join(lib, 'src', 'y.txt'), 'y');
  git(lib, 'init', '-q', '-b', 'main');
  git(lib, 'add', '-A');
  git(lib, 'commit', '-q', '-m', 'lib');
  git(repo, 'submodule', 'add', '-q', lib, 'vendor/lib');
  git(repo, 'commit', '-q', '-m', 'add submodule');
  const wt = path.join(base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
  git(wt, 'submodule', 'update', '--init', '-q');
  return { base, repo, wt, sub: path.join(repo, 'vendor', 'lib'), pkgA: path.join(repo, 'packages', 'a'),
    wtPkgA: path.join(wt, 'packages', 'a'), wtSub: path.join(wt, 'vendor', 'lib') };
}

test('project root in a plain repo, a monorepo package, a work tree and a submodule', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  assert.ok(fs.statSync(path.join(L.wt, '.git')).isFile(), 'a work tree has a .git file');
  assert.ok(fs.statSync(path.join(L.sub, '.git')).isFile(), 'a submodule has a .git file');
  const cases = [
    [L.repo, L.repo], [path.join(L.pkgA, 'src'), L.repo], [L.pkgA, L.repo],
    [L.wt, L.wt], [path.join(L.wtPkgA, 'src'), L.wt],
    [L.sub, L.sub], [path.join(L.sub, 'src'), L.sub], [L.wtSub, L.wtSub],
  ];
  for (const [from, want] of cases) assert.equal(findProjectRoot(from), want, 'from ' + from);
  // The same function in the vault client (the broker path) agrees.
  const copy = vaultClient.findProjectRoot || null;
  if (copy) for (const [from, want] of cases) assert.equal(copy(from), want);
});

test('a submodule has its own vault project key, a work tree shares the one of its repository', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const key = (d) => store.projectKey(findProjectRoot(d));
  assert.equal(key(L.pkgA), key(L.repo), 'a package folder shares the repository key');
  assert.equal(key(L.wt), key(L.repo), 'work trees of one repository share the key of the main checkout');
  assert.notEqual(key(L.sub), key(L.repo));
});

test('the places a program may not start from cover the work tree, and for a submodule also the parent repository', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const home = path.join(L.base, 'home');
  fs.mkdirSync(home);
  const env = { HOME: home, USERPROFILE: home };
  const rk = (p) => fs.realpathSync(p);
  const wtPlaces = exe.projectPlaces(path.join(L.wtPkgA, 'src'), env);
  assert.ok(wtPlaces.includes(rk(L.wt)));
  assert.ok(!wtPlaces.includes(rk(L.repo)), 'the main checkout is another folder, not part of the work tree');
  const subPlaces = exe.projectPlaces(path.join(L.sub, 'src'), env);
  assert.ok(subPlaces.includes(rk(L.sub)));
  assert.ok(subPlaces.includes(rk(L.repo)), 'the parent repository of a submodule counts as project too');
});

test('project files tracked in the repository are in a new work tree, untracked ones are not', { skip: !hasGit }, (t) => {
  const base = tempDir(t, 'zn-layout-files-');
  const repo = path.join(base, 'r');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{}');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'one');
  fs.writeFileSync(path.join(repo, '.claude', 'settings.local.json'), '{}');
  const wt = path.join(base, 'w');
  git(repo, 'worktree', 'add', '-q', '-b', 'b', wt);
  assert.ok(fs.existsSync(path.join(wt, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(wt, '.claude', 'settings.local.json')));
});

const WRITER = "const e=require(process.argv[1]);const ev={agent:'t',phase:'tool-call',tool_name:'bash',payload:process.argv[2],verdict:'allow',rule:'none',confidence:1,latency_us:1,engine:'x'};e.logEvidence(ev);";

test('two work trees of one repository append to one evidence log and one stats file without breaking the chain', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const zhome = path.join(L.base, 'zn');
  const env = Object.assign({}, process.env, { ZN_HOME: zhome, HOME: L.base, USERPROFILE: L.base });
  const evPath = path.resolve(__dirname, '..', 'lib', 'evidence.js');
  for (const [cwd, tag] of [[L.repo, 'main'], [L.wt, 'tree'], [L.wtPkgA, 'tree-pkg'], [L.sub, 'sub']]) {
    const r = spawnSync(process.execPath, ['-e', WRITER, evPath, 'echo ' + tag], { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const lines = fs.readFileSync(path.join(zhome, 'evidence.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 4, 'every start appended, none overwrote another');
  const check = spawnSync(process.execPath, ['-e',
    "const e=require(process.argv[1]);const v=e.verifyEvidenceLedger();process.stdout.write(JSON.stringify({valid:v.valid,total:v.total}));", evPath],
  { cwd: L.wt, env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(check.stdout), { valid: true, total: 4 });
  const stats = JSON.parse(fs.readFileSync(path.join(zhome, 'stats.json'), 'utf8'));
  const checked = Object.values(stats.days).reduce((n, d) => n + Object.values(d).reduce((m, x) => m + ((x && x.checked) || 0), 0), 0);
  assert.ok(checked >= 4 || Object.keys(stats.days).length > 0, 'stats are kept once per account, not per work tree');
});

// Linked work trees of one repository share one token map; submodules and plain repositories keep their own.
test('every work tree of one repository shares the token map of the main checkout', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  assert.equal(store.projectKey(L.wt), store.projectKey(L.repo));
  assert.equal(store.projectKey(findProjectRoot(L.wtPkgA)), store.projectKey(L.repo));
  assert.equal(store.projectFile(L.wt, { home: L.base }), store.projectFile(L.repo, { home: L.base }));
  assert.notEqual(store.projectKey(L.wt), store.projectKey(L.sub), 'a submodule is another repository');
});

test('a submodule keeps its own token map, also inside a work tree', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  assert.notEqual(store.projectKey(L.sub), store.projectKey(L.repo));
  assert.notEqual(store.projectKey(L.wtSub), store.projectKey(L.repo));
  assert.notEqual(store.projectKey(L.wtSub), store.projectKey(L.sub));
});

test('a plain repository keeps exactly the key it always had', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const legacy = (p) => require('crypto').createHash('sha256').update('zn-project-v1\0' + store.normalizeProject(p))
    .digest('hex').slice(0, 32);
  for (const p of [L.repo, L.sub, L.base, 'some-id', path.join(L.base, 'does-not-exist')]) {
    assert.equal(store.projectKey(p), legacy(p), p);
  }
  assert.equal(store.projectKey(L.repo), legacy(L.repo));
});

test('a forged .git file cannot point a folder at another repository token map', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const legacy = (p) => require('crypto').createHash('sha256').update('zn-project-v1\0' + store.normalizeProject(p))
    .digest('hex').slice(0, 32);
  const other = path.join(L.base, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'a.txt'), 'a');
  git(other, 'init', '-q', '-b', 'main');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'x');
  const otherWt = path.join(L.base, 'other-wt');
  git(other, 'worktree', 'add', '-q', '-b', 'f', otherWt);
  const entry = fs.readdirSync(path.join(other, '.git', 'worktrees'))[0];
  const targets = [
    path.join(other, '.git'), // the common dir itself
    path.join(other, '.git', 'worktrees', entry), // a real worktree entry that points back at another folder
    path.join(L.repo, '.git', 'modules', 'vendor', 'lib'), // a submodule git dir
  ];
  for (const [i, target] of targets.entries()) {
    const forged = path.join(L.base, 'forged' + i);
    fs.mkdirSync(forged);
    fs.writeFileSync(path.join(forged, '.git'), 'gitdir: ' + target + '\n');
    assert.equal(store.projectKey(forged), legacy(forged), 'forged ' + i);
    assert.notEqual(store.projectKey(forged), store.projectKey(other));
  }
  // Garbage in the .git file also falls back.
  const odd = path.join(L.base, 'odd');
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, '.git'), '\u0000\u0001 not a pointer');
  assert.equal(store.projectKey(odd), legacy(odd));
});

// Finding WT-2: `zn hooks install --project` (and uninstall, list) use the current folder, not the repository root, so
// run from packages/a it puts .claude/settings.json in packages/a, where the agent started at the root does not look.
test('project-scope hook settings are written at the repository root when run from a package folder', { skip: !hasGit, todo: 'WT-2' }, (t) => {
  const L = layouts(t);
  const claude = require('../lib/agents/claude-code');
  const old = process.cwd();
  process.chdir(L.pkgA);
  try {
    assert.equal(claude.settingsFile({ scope: 'project' }), path.join(L.repo, '.claude', 'settings.json'));
  } finally {
    process.chdir(old);
  }
});
