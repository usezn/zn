'use strict';

// One check of a command asks the disk once for each path. A command with {} or $f and .. is read again at every depth, and each reading
// names the same folders. Asked every time, one harmless find made over a thousand lookups, and where a lookup is slow (a
// network home folder, /home on macOS) the check ran out of time and refused it. The commands are given as text; nothing is run.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('../lib/broker/files');
const policy = require('../lib/hooks/policy');

const HOME = path.resolve('/home/example');
const opts = { home: HOME, cwd: path.join(HOME, 'app'), env: { HOME } };
const LEVELS = [
  'find . -name x -execdir node ../../run.js {} \\;',
  'find . -name x -execdir cp {} ../backup/ \\;',
  "find a b c d e f g h i j -name '*.js' -execdir cat ../LICENSE \\;",
  'find /home/deploy -name x -execdir node ../../run.js {} \\;',
  'for d in */*; do ls $d/../..; done',
];

/** How many times fn asks the disk about each path. */
function lookupsOf(fn) {
  const saved = { existsSync: fs.existsSync, realpathSync: fs.realpathSync, lstatSync: fs.lstatSync };
  const code = path.resolve(__dirname, '..', 'lib') + path.sep; // node resolves the files of the package it loads: not a lookup of the check
  const asked = new Map();
  const count = (name, f) => function (p, ...rest) { const k = name + ' ' + p; if (!String(p).startsWith(code)) asked.set(k, (asked.get(k) || 0) + 1); return f.call(fs, p, ...rest); };
  fs.existsSync = count('exists', saved.existsSync);
  fs.lstatSync = count('lstat', saved.lstatSync);
  fs.realpathSync = Object.assign(count('realpath', saved.realpathSync), { native: count('native', saved.realpathSync.native) });
  try { fn(); } finally { Object.assign(fs, saved); }
  return asked;
}

test('a command that is read at every depth asks the disk once for each path', () => {
  policy.bashDenial('ls', opts);
  for (const cmd of LEVELS) {
    const asked = lookupsOf(() => policy.bashDenial(cmd, opts));
    const again = [...asked].filter(([, n]) => n > 1);
    assert.deepStrictEqual(again, [], cmd);
    const total = [...asked.values()].reduce((a, b) => a + b, 0);
    assert.ok(total < 60, cmd + ': ' + total + ' lookups');
  }
});

test('a cd, a .env path and a moved zn folder ask once for each path too', () => {
  const moved = { ...opts, env: { HOME, ZN_HOME: path.resolve('/srv/zn-state') } };
  for (const cmd of ['cd app/.. && cat ../x/.env && cat ../x/.env.local', 'cd a && cd ../b && cat ../c/.env', 'find . -name x -execdir node ../../run.js {} \\;']) {
    const again = [...lookupsOf(() => policy.bashDenial(cmd, moved))].filter(([, n]) => n > 1);
    assert.deepStrictEqual(again, [], cmd);
  }
});

test('nothing is asked below a folder that is not there', () => {
  const gone = path.join(HOME, 'never-there');
  const below = ['a', 'a/b', 'a/b/.git'].map((r) => path.join(gone, r));
  const sum = (asked, re) => [...asked].filter(([k]) => re.test(k)).reduce((a, [, n]) => a + n, 0);
  const all = () => { for (const p of below) { assert.strictEqual(files.exists(p), false); assert.strictEqual(files.realOf(p, fs.realpathSync), null); assert.strictEqual(files.realOf(p, fs.realpathSync.native), null); } };
  for (const first of [() => files.exists(gone), () => files.realOf(gone, fs.realpathSync.native)]) {
    const asked = lookupsOf(() => files.withLookups(() => { first(); all(); }));
    assert.deepStrictEqual([...asked].filter(([, n]) => n > 1), []);
    assert.strictEqual(sum(asked, /^(?:exists|realpath|native) /), 0, 'the names were read one by one: there is nothing more to ask');
    assert.strictEqual([...asked.keys()].filter((k) => k.startsWith('lstat ' + gone + path.sep)).length, 0);
  }
  assert.strictEqual(sum(lookupsOf(() => { files.exists(gone); all(); }), /^(?:exists|realpath|native) /), 10, 'outside a check every question is asked');
});

test('what is missing below a link is missing below the folder it leads to, and what is there is still asked', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-lookups-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'data', 'there'), { recursive: true });
  fs.symlinkSync(path.join(home, 'data'), path.join(home, 'link'), 'junction');
  const by = (d, ...r) => path.join(home, d, ...r);
  const asked = lookupsOf(() => files.withLookups(() => {
    assert.strictEqual(files.realOf(by('link'), fs.realpathSync), by('data'));
    assert.strictEqual(files.exists(by('link', 'gone')), false);
    assert.strictEqual(files.exists(by('data', 'gone')), false);
    assert.strictEqual(files.realOf(by('data', 'gone', 'a'), fs.realpathSync.native), null);
    assert.strictEqual(files.exists(by('data', 'there')), true);
    assert.strictEqual(files.exists(by('data-2')), false);
  }));
  assert.deepStrictEqual([...asked].filter(([, n]) => n > 1), []);
  assert.deepStrictEqual([...asked.keys()].filter((k) => !k.startsWith('lstat ')), ['realpath ' + by('link'), 'exists ' + by('data', 'there')]);
  assert.strictEqual(asked.has('lstat ' + by('data', 'gone', 'a')), false);
});

test('a folder that is there, a name that only starts the same, a .. and an error that is not "not there" are still asked', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-lookups-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'app-2'));
  fs.writeFileSync(path.join(home, 'app-2', 'f'), 'x');
  files.withLookups(() => {
    assert.strictEqual(files.exists(path.join(home, 'app')), false);
    assert.strictEqual(files.exists(path.join(home, 'app-2', 'f')), true, 'app is missing, app-2 is not');
    assert.strictEqual(files.realOf(path.join(home, 'app-2', 'f'), fs.realpathSync), path.join(home, 'app-2', 'f'));
    assert.strictEqual(files.exists(home + path.sep + 'app' + path.sep + '..' + path.sep + 'app-2'), fs.existsSync(home + path.sep + 'app' + path.sep + '..' + path.sep + 'app-2'));
  });
  const saved = fs.realpathSync;
  fs.realpathSync = Object.assign(() => { throw Object.assign(new Error('no'), { code: 'EACCES' }); }, { native: saved.native });
  try {
    files.withLookups(() => {
      assert.strictEqual(files.realOf(path.join(home, 'app-2'), fs.realpathSync), null);
      assert.strictEqual(files.exists(path.join(home, 'app-2', 'f')), true, 'an error does not say that the folder is missing');
    });
  } finally { fs.realpathSync = saved; }
});

test('the next command asks the disk again: a link made in between is followed', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-lookups-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'app'));
  fs.mkdirSync(path.join(home, '.aws'));
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), 'x');
  const o = { home, cwd: path.join(home, 'app'), env: { HOME: home } };
  assert.strictEqual(policy.bashDenial('cat notes/credentials', o), null);
  // A junction on Windows, which needs no privilege; elsewhere the type is ignored.
  fs.symlinkSync(path.join(home, '.aws'), path.join(home, 'app', 'notes'), 'junction');
  assert.match(policy.bashDenial('cat notes/credentials', o) || '', /credential/i);
  fs.unlinkSync(path.join(home, 'app', 'notes'));
  assert.strictEqual(policy.bashDenial('cat notes/credentials', o), null);
});

test('what was looked up is dropped when a check ends, also with an error, and is kept inside it', () => {
  const p = path.join(HOME, 'never-there', 'a');
  const twice = () => { files.realTargetOf(p); files.realTargetOf(p); };
  const times = (asked) => Math.max(...[...asked].filter(([k]) => !k.startsWith('lstat ')).map(([, n]) => n), 0);
  const links = (asked) => Math.max(...[...asked].filter(([k]) => k.startsWith('lstat ')).map(([, n]) => n));
  assert.strictEqual(times(lookupsOf(twice)), 2, 'outside a check nothing is kept');
  assert.ok(links(lookupsOf(twice)) > 1);
  assert.strictEqual(links(lookupsOf(() => files.withLookups(twice))), 1);
  assert.ok(times(lookupsOf(() => files.withLookups(twice))) <= 1);
  assert.strictEqual(links(lookupsOf(() => files.withLookups(() => { files.withLookups(twice); twice(); }))), 1, 'a check inside a check shares it');
  assert.throws(() => files.withLookups(() => { throw new Error('stopped'); }), /stopped/);
  assert.strictEqual(times(lookupsOf(twice)), 2, 'nothing is left after an error');
});

test('a realpath that fails gives the path as written, and each resolver keeps its own answers', () => {
  const p = path.join(HOME, 'never-there', 'a');
  const fails = () => { throw new Error('no'); };
  files.withLookups(() => {
    assert.strictEqual(files.nativeTargetOf(p, { platform: 'win32', realpath: fails }), p);
    assert.strictEqual(files.nativeTargetOf(p, { platform: 'win32', realpath: fails }), p);
    assert.notStrictEqual(files.nativeTargetOf(p, { platform: 'win32', realpath: () => path.resolve('/elsewhere') }), p);
  });
});
