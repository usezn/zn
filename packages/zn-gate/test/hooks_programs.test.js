'use strict';
process.env.ZN_STATS = 'off';

// A hook starts programs through lib/programs.js only: that is where the guard of hooks/far-guard.js refuses one on another computer, also for
// a file that took the function before the guard was in place. And the guard stays cheap: it runs at every file call of every hook.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { isBuiltin } = require('module');
const { tempDir } = require('./helpers/tmp');
const { listAdapters } = require('../lib/agents');
const { installFarGuard } = require('../lib/hooks/far-guard');
const programs = require('../lib/programs');

const PKG = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const FAR = WIN ? '\\\\files.example\\share\\' : '/net/files.example/share/';

/* The names a file asks require() or import() for, and the calls whose name is worked out (process.getBuiltinModule() included). Comment lines are left out. */
function asked(text) {
  const code = text.replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
  const names = [];
  const computed = [];
  for (const m of code.matchAll(/\b(?:require|import|getBuiltinModule)\s*\(\s*(?:(['"])([^'"]+)\1\s*\)|([^)'"][^)]*|'[^']*'\s*\+[^)]*)\))/g)) {
    if (m[2]) names.push(m[2]); else computed.push(m[3].trim());
  }
  return { names, computed };
}

/* Every file of the package that lib/hooks/runner.js can load, with the names each one asks for. */
function reachable() {
  const found = new Map();
  const todo = [path.join(PKG, 'lib', 'hooks', 'runner.js')];
  while (todo.length) {
    const file = todo.pop();
    if (found.has(file)) continue;
    const { names, computed } = file.endsWith('.js') ? asked(fs.readFileSync(file, 'utf8')) : { names: [], computed: [] };
    found.set(file, names);
    for (const n of names) if (n.startsWith('.')) todo.push(require.resolve(path.resolve(path.dirname(file), n)));
    for (const c of computed) {
      assert.match(c, /^'\.\.\/agents\/' \+ agentId$/, path.relative(PKG, file) + ' loads a file whose name this test cannot follow');
      for (const id of listAdapters()) todo.push(require.resolve(path.join(PKG, 'lib', 'agents', id)));
    }
  }
  return found;
}

const STARTS = /^(?:node:)?(?:child_process|cluster|worker_threads)$/;

test('no file that a hook can load asks for child_process itself', () => {
  const found = reachable();
  const rel = [...found.keys()].map((f) => path.relative(PKG, f).replace(/\\/g, '/'));
  for (const f of ['lib/programs.js', 'lib/hooks/far-guard.js', 'lib/broker/files.js', 'lib/vault/keychain.js', 'lib/agents/antigravity.js', 'lib/agents/claude-code.js', 'lib/evidence_checkpoints.js']) assert.ok(rel.includes(f), f + ' is followed');
  const own = [...found].filter(([, names]) => names.some((n) => STARTS.test(n))).map(([f]) => path.relative(PKG, f).replace(/\\/g, '/'));
  assert.deepEqual(own, ['lib/programs.js'], 'use lib/programs.js');
  for (const [f, names] of found) for (const n of names) assert.ok(n.startsWith('.') || isBuiltin(n) || n === 'age-encryption', path.relative(PKG, f) + ' loads ' + n + ', which this test does not follow');
});

test('the test above sees each way of asking', () => {
  for (const line of ["const { spawnSync } = require('child_process');", 'x = require("node:child_process").spawn;', "  r = require( 'child_process' ).spawnSync(a);", "await import('child_process')", "process.getBuiltinModule('child_process').spawnSync(a);"]) {
    assert.ok(asked(line).names.some((n) => STARTS.test(n)), line);
  }
  assert.deepEqual(asked("// require('child_process')\n * require('child_process')\n"), { names: [], computed: [] });
  assert.deepEqual(asked('require(name)').computed, ['name']);
});

test('a function taken before the guard is refused too, and works again without it', () => {
  const { spawnSync, spawn, execFileSync } = programs;
  const undo = installFarGuard();
  try {
    assert.equal(spawnSync(process.execPath, ['-e', ''], { cwd: FAR }).error.code, 'EACCES');
    assert.throws(() => spawn(process.execPath, ['-e', ''], { cwd: FAR }), { code: 'EACCES' });
    assert.throws(() => execFileSync(FAR + 'x.exe'), { code: 'EACCES' });
    assert.equal(spawnSync(process.execPath, ['-e', 'process.stdout.write("ok")'], { encoding: 'utf8' }).stdout, 'ok');
  } finally { undo(); }
  assert.equal(execFileSync(process.execPath, ['-e', 'process.stdout.write("ok")'], { encoding: 'utf8' }), 'ok');
});

/* What fn asks the disk with the guard in place, as 'lstatSync a/b' with paths below dir. */
function lookups(dir, fn) {
  const saved = { lstatSync: fs.lstatSync, statSync: fs.statSync, existsSync: fs.existsSync, readlinkSync: fs.readlinkSync };
  const list = [];
  for (const n of Object.keys(saved)) fs[n] = function (p, ...rest) { if (String(p).startsWith(dir)) list.push(n + ' ' + path.relative(dir, String(p)).replace(/\\/g, '/')); return saved[n].call(fs, p, ...rest); };
  const undo = installFarGuard();
  try { fn(list); } finally { undo(); Object.assign(fs, saved); }
  return list;
}

test('the guard asks about a real folder once, and never asks twice whether a name is there', (t) => {
  const dir = fs.realpathSync.native(tempDir(t, 'zn-asks-'));
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'b', 'f'), 'x');
  const at = (...n) => path.join(dir, ...n);
  const list = lookups(dir, () => {
    assert.equal(fs.existsSync(at('a', 'b', 'none')), false);
    assert.equal(fs.statSync(at('a', 'b', 'none2'), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.existsSync(at('gone', 'x')), false);
    fs.closeSync(fs.openSync(at('a', 'b', 'f'), 'r')); // not readFileSync: Node.js 18 calls openSync inside it, which asks again
  });
  assert.deepEqual(list, ['lstatSync ', 'lstatSync a', 'lstatSync a/b', 'lstatSync a/b/none', 'lstatSync a/b/none2', 'lstatSync gone', 'lstatSync a/b/f']);
  // The error of a missing name is the usual one.
  lookups(dir, () => assert.throws(() => fs.statSync(at('a', 'none')), { code: 'ENOENT', syscall: 'stat' }));
});

test('a search of the PATH asks once for each name, and loading the hook makes none', (t) => {
  const dir = fs.realpathSync.native(tempDir(t, 'zn-path-'));
  const bins = ['one', 'two', 'three'].map((n) => path.join(dir, n));
  for (const b of bins) fs.mkdirSync(b);
  const exe = require('../lib/exe');
  const env = { PATH: bins.join(path.delimiter), PATHEXT: '.EXE;.CMD' };
  for (const find of [() => exe.resolveExecutable('zn', env), () => exe.whichSync('zn', env.PATH)]) {
    const list = lookups(dir, () => assert.equal(find(), null));
    assert.deepEqual(list.filter((x) => !/\/zn/.test(x)), ['lstatSync ', 'lstatSync one', 'lstatSync two', 'lstatSync three']);
    assert.equal(new Set(list.map((x) => x.replace(/^\w+ /, ''))).size, list.length, list.join(', '));
  }
  // The message that names zn is made when it is used, not when a hook loads the file.
  const code = "const exe = require('./lib/exe'); let n = 0; exe.resolveExecutable = () => { n++; return null; }; const e = require('./lib/scrub/engine'); require('./lib/hooks/runner'); " +
    "const before = n; process.stdout.write(JSON.stringify([before, /unlock/.test(e.LOCKED_WARNING), n]));";
  assert.deepEqual(JSON.parse(programs.execFileSync(process.execPath, ['-e', code], { cwd: PKG, encoding: 'utf8' })), [0, true, 1]);
});

test('a real folder that becomes a link is not looked at again until the hook ends', { skip: WIN && 'the folder is swapped for a link to a path of another system' }, (t) => {
  const dir = fs.realpathSync.native(tempDir(t, 'zn-asks-'));
  const real = path.join(dir, 'real');
  const link = fs.symlinkSync; // another program swaps the folder
  const rename = fs.renameSync;
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'f'), 'x');
  const { leadsFar } = require('../lib/broker/files');
  const undo = installFarGuard();
  try {
    assert.equal(fs.existsSync(path.join(real, 'f')), true);
    rename.call(fs, real, path.join(dir, 'old'));
    link.call(fs, FAR + 'docs', real);
    assert.equal(leadsFar(path.join(real, 'f')), null);
  } finally { undo(); }
  assert.equal(leadsFar(path.join(real, 'f')), FAR + 'docs/f');
});

test('a link made or moved while the hook runs is seen', (t) => {
  const dir = fs.realpathSync.native(tempDir(t, 'zn-asks-'));
  const at = (...n) => path.join(dir, ...n);
  const away = WIN ? 'Q:\\docs' : FAR + 'docs'; // a junction, which needs no right on Windows, leads to a drive that is not the user's
  const link = fs.symlinkSync; // another program makes the links
  fs.mkdirSync(at('real'));
  fs.writeFileSync(at('real', 'f'), 'x');
  link(at('real'), at('link'), 'junction');
  lookups(dir, () => {
    // Each name is asked about first, as a missing one, a file and a link of this computer.
    assert.equal(fs.existsSync(at('later', 'x')), false);
    assert.equal(fs.readFileSync(at('real', 'f'), 'utf8'), 'x');
    assert.equal(fs.readFileSync(at('link', 'f'), 'utf8'), 'x');
    link(away, at('later'), 'junction');
    for (const [name, was] of [['new-f', at('real', 'f')], ['new-link', at('link')]]) {
      link(away, at(name), 'junction');
      if (WIN) fs.unlinkSync(was); // elsewhere one step puts the link in its place
      fs.renameSync(at(name), was);
    }
    for (const p of [at('later', 'x'), at('real', 'f'), at('link', 'f'), at('link')]) assert.throws(() => fs.readFileSync(p), { code: 'EACCES' }, p);
  });
});
