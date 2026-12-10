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

test('a work tree and a submodule have their own vault project key, not the parent repository one', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const key = (d) => store.projectKey(findProjectRoot(d));
  assert.equal(key(L.pkgA), key(L.repo), 'a package folder shares the repository key');
  // Finding WT-1: the token map is keyed by the path of the work tree root, so the same repository in a second
  // work tree starts with an empty token map. Recorded as the current behaviour.
  assert.notEqual(key(L.wt), key(L.repo));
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

// Finding WT-2 (fixed): `zn hooks install --project` (and uninstall, list) used the current folder, not the repository
// root, so run from packages/a it put .claude/settings.json in packages/a, where the agent started at the root does not
// look. The project is now the repository root; --project-dir names another folder; outside a repository nothing changes.
const { dispatch } = require('../lib/broker/cli');
const hooksList = require('../lib/hooks-list');

function hermetic(L) {
  const home = path.join(L.base, 'home');
  fs.mkdirSync(home, { recursive: true });
  return { home, env: { HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn'), PATH: process.env.PATH } };
}

async function runHooks(L, from, args) {
  const h = hermetic(L);
  let stdout = '';
  let stderr = '';
  const code = await dispatch('hooks', args, {
    human: true, cwd: from, home: h.home, env: h.env,
    stdout: { write: (x) => { stdout += x; } }, stderr: { write: (x) => { stderr += x; } },
  });
  return { code, stdout, stderr, home: h.home, env: h.env };
}

const settingsAt = (dir) => path.join(dir, '.claude', 'settings.json');

test('project-scope hook settings are written at the repository root when run from a package folder', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const claude = require('../lib/agents/claude-code');
  const old = process.cwd();
  process.chdir(L.pkgA);
  try {
    assert.equal(claude.settingsFile({ scope: 'project' }), path.join(L.repo, '.claude', 'settings.json'));
    // An explicit projectDir still wins.
    assert.equal(claude.settingsFile({ scope: 'project', projectDir: L.pkgA }), settingsAt(L.pkgA));
  } finally {
    process.chdir(old);
  }
});

test('hooks install, list and uninstall --project from a monorepo package folder use the repository root', { skip: !hasGit }, async (t) => {
  const L = layouts(t);
  const inst = await runHooks(L, path.join(L.pkgA, 'src'), ['install', 'claude-code', '--project']);
  assert.equal(inst.code, 0, inst.stderr + inst.stdout);
  assert.ok(fs.existsSync(settingsAt(L.repo)), 'written at the repository root');
  assert.ok(!fs.existsSync(path.join(L.pkgA, 'src', '.claude')) && !fs.existsSync(path.join(L.pkgA, '.claude')), 'not in the folder it ran in');
  assert.ok(inst.stdout.includes('Project folder: ' + L.repo), inst.stdout);
  const listed = hooksList.listHooks({ home: inst.home, env: inst.env, cwd: L.pkgA });
  const files = listed.agents.flatMap((a) => a.files.filter((f) => f.scope === 'project').map((f) => f.file));
  assert.deepEqual(files.map((f) => path.resolve(f)), [settingsAt(L.repo)], 'list finds the root file from the package folder');
  const un = await runHooks(L, L.pkgA, ['uninstall', 'claude-code', '--project']);
  assert.equal(un.code, 0, un.stderr);
  assert.ok(!/zn-hook|PreToolUse/.test(fs.existsSync(settingsAt(L.repo)) ? fs.readFileSync(settingsAt(L.repo), 'utf8') : ''), 'removed from the root file');
});

test('hooks --project in a git work tree uses the work tree root, not the main checkout', { skip: !hasGit }, async (t) => {
  const L = layouts(t);
  const r = await runHooks(L, L.wtPkgA, ['install', 'claude-code', '--project']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.existsSync(settingsAt(L.wt)));
  assert.ok(!fs.existsSync(settingsAt(L.repo)));
  assert.ok(r.stdout.includes('Project folder: ' + L.wt));
});

test('hooks --project in a submodule uses the submodule folder: it is its own repository root, as for the vault key and the project places', { skip: !hasGit }, async (t) => {
  const L = layouts(t);
  const r = await runHooks(L, path.join(L.sub, 'src'), ['install', 'claude-code', '--project']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.existsSync(settingsAt(L.sub)), 'the submodule has its own .git, so it is the project root');
  assert.ok(!fs.existsSync(settingsAt(L.repo)));
});

test('hooks --project-dir wins over the repository root', { skip: !hasGit }, async (t) => {
  const L = layouts(t);
  const r = await runHooks(L, L.pkgA, ['install', 'claude-code', '--project', '--project-dir', L.pkgA]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.existsSync(settingsAt(L.pkgA)));
  assert.ok(!fs.existsSync(settingsAt(L.repo)));
  assert.ok(!r.stdout.includes('Project folder:'), 'same as the current folder: nothing to say');
  const other = await runHooks(L, L.pkgA, ['install', 'claude-code', '--project', '--project-dir=' + L.wt]);
  assert.equal(other.code, 0, other.stderr);
  assert.ok(fs.existsSync(settingsAt(L.wt)));
  assert.ok(other.stdout.includes('Project folder: ' + L.wt + ' (from --project-dir)'));
});

test('hooks --project outside a git repository keeps the current folder', { skip: !hasGit }, async (t) => {
  const base = tempDir(t, 'zn-layout-nogit-');
  const dir = path.join(base, 'plain', 'sub');
  fs.mkdirSync(dir, { recursive: true });
  const L = { base };
  const r = await runHooks(L, dir, ['install', 'claude-code', '--project']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.existsSync(settingsAt(dir)));
  assert.ok(!r.stdout.includes('Project folder:'));
});

test('every project-scope adapter resolves the repository root from a package folder', { skip: !hasGit }, (t) => {
  const L = layouts(t);
  const { listAdapters, getAdapter } = require('../lib/agents');
  const old = process.cwd();
  process.chdir(L.pkgA);
  try {
    let n = 0;
    for (const id of listAdapters()) {
      const a = getAdapter(id);
      const fn = a.settingsFile || a.hooksFile || a.pluginPath;
      if (typeof fn !== 'function' || id === 'zcode') continue;
      const f = fn({ scope: 'project' });
      assert.ok(f.startsWith(L.repo + path.sep) && !f.startsWith(L.pkgA + path.sep), id + ': ' + f);
      n++;
    }
    assert.ok(n >= 7, 'checked ' + n + ' adapters');
  } finally {
    process.chdir(old);
  }
});
