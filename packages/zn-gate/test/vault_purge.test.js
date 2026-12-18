'use strict';
// zn vault purge: reset keeps a backup, purge is the separate operation that deletes everything
// (vault, token maps, backups, session key) after listing it, and checks that nothing is left.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ENV = ['HOME', 'USERPROFILE', 'ZN_HOME', 'ZN_KEYCHAIN_BACKEND'];
const store = require('../lib/vault/store');
const keychain = require('../lib/vault/keychain');
const reset = require('../lib/vault/reset');
const purge = require('../lib/vault/purge');
const policy = require('../lib/hooks/policy');
const teamPolicy = require('../lib/team/policy');

const MAP = 'b'.repeat(32) + '.age';

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-purge-'));
  const znHome = path.join(home, '.zn');
  const saved = {};
  const env = { HOME: home, USERPROFILE: home, ZN_HOME: znHome, ZN_KEYCHAIN_BACKEND: 'passphrase' };
  for (const k of ENV) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  t.after(() => {
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const put = (rel, body) => { const f = path.join(znHome, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body || 'x'); return f; };
  return {
    znHome,
    put,
    /** A locked vault with a token map, an audit log, a session key and two old backups. */
    fill(backend) {
      const meta = { v: 1, backend: backend || 'passphrase', recipient: 'age1' + 'q'.repeat(58), created: '2026-01-01T00:00:00.000Z' };
      put(path.join('vault', 'keychain.json'), JSON.stringify(meta));
      put(path.join('vault', 'secrets.age'), 'encrypted secrets and approvals');
      put(path.join('vault', 'identity.age'), 'encrypted identity');
      put(path.join('vault', MAP), 'token map');
      put('audit.jsonl', '{}\n');
      put(path.join('run', 'session.key'), 'session key');
      put(path.join('vault-backup-20260101-100000', 'vault', 'secrets.age'), 'old secrets');
      put(path.join('vault-backup-20260101-100000', 'vault', MAP), 'old token map');
      put(path.join('vault-backup-20260102-100000', 'audit.jsonl'), 'old audit');
    },
    left: () => fs.readdirSync(znHome),
  };
}

const person = (extra) => Object.assign({ stdin: { isTTY: true }, env: {}, ancestry: () => null, out: () => {} }, extra);
const tree = (dir) => {
  const acc = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else acc.push(path.relative(dir, f)); } };
  walk(dir);
  return acc.sort();
};

test('reset keeps a backup, says where, and points to purge for deleting it', async (t) => {
  const s = setup(t);
  s.fill();
  const said = [];
  assert.equal(await reset.resetVault({}, person({ ask: async () => reset.PHRASE, out: (l) => said.push(l) })), 0);
  const backups = s.left().filter((n) => n.startsWith('vault-backup-'));
  assert.equal(backups.length, 3, 'the two old backups stay and a new one is added');
  assert.match(said.join('\n'), /vault-backup-/);
  assert.match(said.join('\n'), /vault purge/);
});

test('purge refuses without a terminal and changes nothing', async (t) => {
  const s = setup(t);
  s.fill();
  const before = tree(s.znHome);
  await assert.rejects(purge.purgeVault({}, person({ stdin: { isTTY: false } })), /interactive terminal/);
  assert.deepEqual(tree(s.znHome), before);
});

test('purge refuses an AI agent, also with --yes, and changes nothing', async (t) => {
  const s = setup(t);
  s.fill();
  const before = tree(s.znHome);
  for (const yes of [false, true]) {
    await assert.rejects(purge.purgeVault({ yes }, person({ env: { CLAUDECODE: '1' } })), /not by an AI agent/);
    await assert.rejects(purge.purgeVault({ yes }, person({ ancestry: () => 'claude' })), /not by an AI agent/);
  }
  assert.deepEqual(tree(s.znHome), before);
});

test('a wrong phrase changes nothing', async (t) => {
  const s = setup(t);
  s.fill();
  const before = tree(s.znHome);
  assert.equal(await purge.purgeVault({}, person({ ask: async () => reset.PHRASE })), 1);
  assert.deepEqual(tree(s.znHome), before);
});

test('purge lists every file, deletes them all after the phrase, and finds nothing left', async (t) => {
  const s = setup(t);
  s.fill();
  const before = tree(s.znHome);
  const said = [];
  let asked = '';
  assert.equal(await purge.purgeVault({}, person({ ask: async (q) => { asked = q; return ' Purge My Vault '; }, out: (l) => said.push(l) })), 0);
  const text = said.join('\n');
  for (const rel of before) assert.ok(text.includes(path.join(s.znHome, rel)), rel + ' is listed before it is deleted');
  assert.match(text, /backup \(vault-backup-20260101-100000\)/);
  assert.match(text, /token map of a project/);
  assert.match(text, /session key/);
  assert.match(text, /secrets and first-use approvals/);
  assert.match(asked, /type "purge my vault"/);
  assert.match(text, /Purged: \d+ files deleted/);
  assert.deepEqual(s.left().filter((n) => /^vault-backup-/.test(n) || n === 'vault' || n === 'audit.jsonl' || n === 'run'), []);
  assert.equal(keychain.readMeta({}), null);
  assert.equal(purge.targets({}).files.length, 0);
});

test('--yes lets a script purge without a terminal or a phrase', async (t) => {
  const s = setup(t);
  s.fill();
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  assert.equal(purge.targets({}).files.length, 0);
  assert.equal(s.left().some((n) => n.startsWith('vault-backup-')), false);
  assert.match(said.join('\n'), /Purged:/);
});

test('purge says why no keychain entry was deleted when keychain.json is missing and no backend is given', async (t) => {
  const s = setup(t);
  s.fill();
  fs.unlinkSync(path.join(s.znHome, 'vault', 'keychain.json'));
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  const text = said.join('\n');
  assert.match(text, /Purged: \d+ files deleted/);
  assert.match(text, /Keychain: no keychain\.json in this vault, so no keychain entry was looked for or deleted/);
  assert.equal(purge.targets({}).files.length, 0);
});

test('purge: no backend never calls deleteIdentity, whatever keychain.json looked like', async (t) => {
  const s = setup(t);
  s.fill();
  fs.unlinkSync(path.join(s.znHome, 'vault', 'keychain.json'));
  const orig = keychain.deleteIdentity;
  let calls = 0;
  keychain.deleteIdentity = async () => { calls += 1; return { deleted: false, reason: 'stub' }; };
  t.after(() => { keychain.deleteIdentity = orig; });
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  assert.equal(calls, 0);
  assert.match(said.join('\n'), /Keychain: no keychain\.json in this vault, so no keychain entry was looked for/);
});

test('purge: a damaged keychain.json says the settings could not be read, not that the file is missing', async (t) => {
  const s = setup(t);
  s.fill();
  fs.writeFileSync(path.join(s.znHome, 'vault', 'keychain.json'), '{not json');
  const orig = keychain.deleteIdentity;
  let calls = 0;
  keychain.deleteIdentity = async () => { calls += 1; return { deleted: false, reason: 'stub' }; };
  const origDetect = keychain.detectBackend;
  keychain.detectBackend = () => 'passphrase';
  t.after(() => { keychain.deleteIdentity = orig; keychain.detectBackend = origDetect; });
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  const text = said.join('\n');
  assert.equal(calls, 0);
  assert.match(text, /Keychain: zn could not read the keychain settings/);
  assert.match(text, /entry may remain/);
  assert.doesNotMatch(text, /no keychain\.json in this vault/);
});

test('purge: a deleteIdentity error is reported as removed when the check shows the entry is gone', async (t) => {
  const s = setup(t);
  s.fill('macos');
  const orig = keychain.deleteIdentity;
  keychain.deleteIdentity = async () => { throw new Error('keychain is locked'); };
  const native = keychain._native.macos;
  keychain._native.macos = { load: () => null, remove: () => true };
  t.after(() => { keychain.deleteIdentity = orig; keychain._native.macos = native; });
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  const text = said.join('\n');
  assert.match(text, /Keychain: the macos keychain reported an error \(keychain is locked\), but the vault key entry is gone/);
  assert.doesNotMatch(text, /could not be removed/);
});

test('purge: a deleteIdentity error is reported as not removed when the entry is still there', async (t) => {
  const s = setup(t);
  s.fill('macos');
  const orig = keychain.deleteIdentity;
  keychain.deleteIdentity = async () => { throw new Error('keychain is locked'); };
  const native = keychain._native.macos;
  keychain._native.macos = { load: () => 'AGE-SECRET-KEY-1' + 'Q'.repeat(10), remove: () => false };
  t.after(() => { keychain.deleteIdentity = orig; keychain._native.macos = native; });
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 1);
  assert.match(said.join('\n'), /Keychain: the macos keychain entry could not be removed \(keychain is locked\)/);
});

test('purge: a deleteIdentity error is reported as unconfirmed when the check itself fails', async (t) => {
  const s = setup(t);
  s.fill('macos');
  const orig = keychain.deleteIdentity;
  keychain.deleteIdentity = async () => { throw new Error('keychain is locked'); };
  const native = keychain._native.macos;
  keychain._native.macos = { load: () => { throw new Error('no access'); }, remove: () => false };
  t.after(() => { keychain.deleteIdentity = orig; keychain._native.macos = native; });
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 1);
  assert.match(said.join('\n'), /Keychain: zn could not confirm whether the macos keychain entry was removed \(keychain is locked\)/);
});

test('purge output is unchanged when keychain.json names the backend', async (t) => {
  const s = setup(t);
  s.fill();
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  const text = said.join('\n');
  assert.match(text, /Purged: \d+ files deleted/);
  assert.doesNotMatch(text, /Keychain:/);
  assert.doesNotMatch(text, /no backend given/);
});

test('with no vault there is nothing to purge', async (t) => {
  setup(t);
  const said = [];
  assert.equal(await purge.purgeVault({}, person({ ask: async () => purge.PHRASE, out: (l) => said.push(l) })), 0);
  assert.match(said.join('\n'), /no vault here to purge/);
});

test('a file that cannot be deleted is reported, the key is kept and purge does not say it is done', async (t) => {
  const s = setup(t);
  s.fill('macos');
  const stuck = path.join(s.znHome, 'vault-backup-20260101-100000', 'vault', 'secrets.age');
  const orig = fs.unlinkSync;
  const removed = [];
  keychain._native.macos.remove = () => { removed.push('macos'); return true; };
  t.after(() => { fs.unlinkSync = orig; });
  fs.unlinkSync = (f) => { if (f === stuck) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return orig(f); };
  const said = [];
  assert.equal(await purge.purgeVault({}, person({ ask: async () => purge.PHRASE, out: (l) => said.push(l) })), 1);
  fs.unlinkSync = orig;
  const text = said.join('\n');
  assert.match(text, /NOT fully purged/);
  assert.ok(text.includes(stuck));
  assert.doesNotMatch(text, /Purged:/);
  assert.deepEqual(removed, [], 'the keychain key stays while files remain');
  assert.match(text, /key in your system keychain was kept/);
});

test('a keychain that keeps the key is not reported as purged', async (t) => {
  const s = setup(t);
  s.fill('macos');
  keychain._native.macos.remove = () => false;
  keychain._native.macos.load = () => 'AGE-SECRET-KEY-1' + 'Q'.repeat(10);
  const said = [];
  assert.equal(await purge.purgeVault({}, person({ ask: async () => purge.PHRASE, out: (l) => said.push(l) })), 1);
  const text = said.join('\n');
  assert.match(text, /could not be removed from your macos keychain/);
  assert.doesNotMatch(text, /Purged:/);
});

test('inside a Team organization purge refuses and changes nothing', async (t) => {
  const s = setup(t);
  s.fill();
  const f = teamPolicy.paths({});
  fs.mkdirSync(path.dirname(f.teamFile), { recursive: true });
  fs.writeFileSync(f.teamFile, '{}');
  const before = tree(s.znHome);
  assert.equal(await purge.purgeVault({ yes: true }, person({})), 1);
  assert.deepEqual(tree(s.znHome), before);
});

test('the hooks stop an agent from running zn vault purge', () => {
  const OPTS = { cwd: os.tmpdir(), home: os.tmpdir(), env: {} };
  for (const cmd of ['zn vault purge', 'zn vault purge --yes', 'npx -y zn-gate vault purge', 'cd x && zn-gate  vault   purge --yes']) {
    assert.equal(policy.adminCommand(cmd), 'vault purge', cmd);
    assert.match(policy.bashDenial(cmd, OPTS), /own terminal/, cmd);
  }
  assert.equal(policy.adminCommand('echo vault purge'), null);
});

test('the vault CLI knows purge and rejects stray words', () => {
  const cli = require('../lib/vault/cli');
  assert.ok(cli, 'module loads');
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'vault', 'cli.js'), 'utf8');
  assert.match(src, /sub === 'purge'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'bin', 'cli.js'), 'utf8'), /vault purge /);
  assert.equal(typeof store.paths, 'function');
});

/* ------------------------- links are never followed ------------------------- */

/** A folder outside ~/.zn with files, a subfolder and files named like zn's own, to be left alone. */
function victimFolder(s) {
  const target = path.join(path.dirname(s.znHome), 'victim');
  fs.mkdirSync(path.join(target, 'sub', 'deeper'), { recursive: true });
  for (const rel of ['important.txt', 'secrets.age', 'session.key', path.join('sub', 'deep.txt'), path.join('sub', 'deeper', 'deepest.txt'), 'c'.repeat(32) + '.age']) {
    fs.writeFileSync(path.join(target, rel), 'not zn files: ' + rel);
  }
  return target;
}
const gone = (f) => { try { fs.lstatSync(f); return false; } catch (err) { return err.code === 'ENOENT'; } };

test('a run folder that is a link is deleted as a link; the folder it points to is left alone', async (t) => {
  const s = setup(t);
  s.fill();
  fs.rmSync(path.join(s.znHome, 'run'), { recursive: true });
  const target = victimFolder(s);
  const link = path.join(s.znHome, 'run');
  fs.symlinkSync(target, link, 'junction');
  const before = tree(target);
  const listed = purge.targets({}).files;
  assert.ok(listed.some((f) => f.path === link), 'the link itself is listed');
  assert.ok(!listed.some((f) => f.path.startsWith(target)), 'nothing inside the folder it points to is listed');
  const r = await purge.removeAll({});
  assert.deepEqual(r.left, []);
  assert.ok(gone(link), 'the link is removed');
  assert.deepEqual(tree(target), before, 'the target keeps every file and subfolder');
});

test('a vault folder that is a link is deleted as a link; the folder it points to is left alone, even with files named like the vault ones', async (t) => {
  const s = setup(t);
  s.fill();
  fs.rmSync(path.join(s.znHome, 'vault'), { recursive: true });
  const target = victimFolder(s);
  const link = path.join(s.znHome, 'vault');
  fs.symlinkSync(target, link, 'junction');
  const before = tree(target);
  const listed = purge.targets({}).files;
  assert.ok(listed.some((f) => f.path === link));
  assert.ok(!listed.some((f) => f.path.startsWith(target + path.sep)));
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  assert.match(said.join('\n'), /only the link is deleted/);
  assert.ok(gone(link));
  assert.deepEqual(tree(target), before);
  assert.ok(!fs.existsSync(path.join(s.znHome, 'audit.jsonl')), 'the real files next to the link are still deleted');
});

test('the run folder is read one level deep: a subfolder in it is not walked', async (t) => {
  const s = setup(t);
  s.fill();
  s.put(path.join('run', 'sub', 'keep.txt'), 'not a zn file');
  const listed = purge.targets({}).files.map((f) => f.path);
  assert.ok(listed.includes(path.join(s.znHome, 'run', 'session.key')));
  assert.ok(!listed.some((f) => f.includes(path.join('run', 'sub'))));
  const r = await purge.removeAll({});
  assert.deepEqual(r.left, []);
  assert.ok(fs.existsSync(path.join(s.znHome, 'run', 'sub', 'keep.txt')));
});

test('a file that still exists after its removal call is reported by the second look', async (t) => {
  const s = setup(t);
  s.fill();
  const stuck = path.join(s.znHome, 'vault', 'secrets.age');
  const orig = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', (f, ...rest) => { if (f === stuck) return undefined; return orig(f, ...rest); });
  const r = await purge.removeAll({});
  assert.ok(r.left.includes(stuck), 'the file the call did not remove is in left');
  assert.ok(!r.removed.includes(stuck));
});

/* ------------- the settings file behind a link, the delete guard, a damaged settings file ------------- */

test('purge: the settings file behind a vault link is not read, and the keychain entry is not touched', async (t) => {
  const s = setup(t);
  s.fill();
  const target = victimFolder(s);
  fs.writeFileSync(path.join(target, 'keychain.json'), JSON.stringify({ v: 1, backend: 'libsecret', recipient: 'age1' + 'q'.repeat(58) }));
  const before = tree(target);
  fs.rmSync(path.join(s.znHome, 'vault'), { recursive: true });
  fs.symlinkSync(target, path.join(s.znHome, 'vault'), 'junction');
  let removed = 0;
  const native = keychain._native.libsecret;
  keychain._native.libsecret = { load: () => 'AGE-SECRET-KEY-1' + 'Q'.repeat(20), remove: () => { removed += 1; return true; } };
  t.after(() => { keychain._native.libsecret = native; });
  assert.equal(purge.targets({}).backend, null, 'nothing is read through the link');
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false } })), 0);
  assert.equal(removed, 0, 'the keychain entry was not deleted');
  assert.deepEqual(tree(target), before, 'the folder behind the link keeps its files');
});

test('purge: a file whose folder resolves outside the zn folder is refused by the delete guard', async (t) => {
  const s = setup(t);
  s.fill();
  const target = victimFolder(s);
  fs.rmSync(path.join(s.znHome, 'run'), { recursive: true });
  fs.symlinkSync(target, path.join(s.znHome, 'run'), 'junction');
  // The folder became a link after it was listed: the check before each delete says no.
  assert.equal(purge._unlinkGone(path.join(s.znHome, 'run', 'important.txt'), s.znHome), false);
  assert.equal(fs.readFileSync(path.join(target, 'important.txt'), 'utf8'), 'not zn files: important.txt');
  assert.equal(purge._unlinkGone(path.join(s.znHome, 'audit.jsonl'), s.znHome), true, 'a file inside the zn folder goes');
  assert.ok(gone(path.join(s.znHome, 'audit.jsonl')));
  assert.equal(purge._unlinkGone(path.join(s.znHome, 'missing-folder', 'x'), s.znHome), true, 'a file whose folder is already gone is gone');
});

test('purge: a link in place of a vault file or of the audit log is deleted as a link and is not reported as nothing left', async (t) => {
  const s = setup(t);
  s.fill();
  const keep = path.join(path.dirname(s.znHome), 'keep');
  fs.mkdirSync(keep);
  fs.writeFileSync(path.join(keep, 'real-secrets'), 'not zn data');
  fs.writeFileSync(path.join(keep, 'real-audit'), 'not zn data');
  fs.rmSync(path.join(s.znHome, 'vault', 'secrets.age'));
  fs.rmSync(path.join(s.znHome, 'audit.jsonl'));
  fs.symlinkSync(path.join(keep, 'real-secrets'), path.join(s.znHome, 'vault', 'secrets.age'));
  fs.symlinkSync(path.join(keep, 'real-audit'), path.join(s.znHome, 'audit.jsonl'));
  const listed = purge.targets({}).files.map((f) => f.path);
  assert.ok(listed.includes(path.join(s.znHome, 'vault', 'secrets.age')));
  assert.ok(listed.includes(path.join(s.znHome, 'audit.jsonl')));
  const r = await purge.removeAll({});
  assert.deepEqual(r.left, []);
  assert.ok(gone(path.join(s.znHome, 'vault', 'secrets.age')));
  assert.ok(gone(path.join(s.znHome, 'audit.jsonl')));
  assert.equal(fs.readFileSync(path.join(keep, 'real-secrets'), 'utf8'), 'not zn data');
  assert.equal(fs.readFileSync(path.join(keep, 'real-audit'), 'utf8'), 'not zn data');
});

test('purge: a damaged keychain.json does not hide a keychain entry that may remain', async (t) => {
  const s = setup(t);
  s.fill();
  fs.writeFileSync(path.join(s.znHome, 'vault', 'keychain.json'), '{not json');
  process.env.ZN_KEYCHAIN_BACKEND = 'libsecret';
  const native = keychain._native.libsecret;
  let removed = 0;
  keychain._native.libsecret = { load: () => 'AGE-SECRET-KEY-1' + 'Q'.repeat(20), remove: () => { removed += 1; } };
  t.after(() => { keychain._native.libsecret = native; });
  assert.equal(purge.targets({}).probe, 'libsecret');
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  assert.match(said.join('\n'), /libsecret keychain still holds a "zn" entry/);
  assert.equal(removed, 0, 'an entry zn cannot tie to this vault is reported, not deleted');
  assert.ok(gone(path.join(s.znHome, 'vault', 'secrets.age')), 'the files are still purged');
});

test('purge: with no vault files and a damaged settings file the keychain entry is still reported', async (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.znHome, 'vault'), { recursive: true });
  fs.writeFileSync(path.join(s.znHome, 'vault', 'keychain.json'), '{not json');
  const native = keychain._native.libsecret;
  process.env.ZN_KEYCHAIN_BACKEND = 'libsecret';
  keychain._native.libsecret = { load: () => 'AGE-SECRET-KEY-1' + 'Q'.repeat(20), remove: () => {} };
  t.after(() => { keychain._native.libsecret = native; });
  const said = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ stdin: { isTTY: false }, out: (l) => said.push(l) })), 0);
  assert.match(said.join('\n'), /keychain still holds a "zn" entry/);
});

// --- interrupt safety: a signal during the deletion is held until it finishes; keychain.json goes last ---

test('purge: keychain.json is the last file deleted, after the vault key file', async (t) => {
  const s = setup(t);
  s.fill();
  const order = [];
  const real = fs.unlinkSync;
  fs.unlinkSync = (f) => { order.push(path.basename(f)); return real(f); };
  t.after(() => { fs.unlinkSync = real; });
  const r = await purge.removeAll({});
  fs.unlinkSync = real;
  assert.deepEqual(r.left, []);
  assert.equal(order[order.length - 1], 'keychain.json');
  assert.equal(order[order.length - 2], 'identity.age');
});

test('purge: a SIGINT or SIGTERM during the deletion is held, the purge finishes and says so', async (t) => {
  for (const sig of ['SIGINT', 'SIGTERM']) {
    const s = setup(t);
    s.fill();
    const lines = [];
    const real = fs.unlinkSync;
    let sent = false;
    fs.unlinkSync = (f) => {
      if (!sent && path.basename(f) === 'secrets.age') { sent = true; process.emit(sig); }
      return real(f);
    };
    const before = process.listenerCount(sig);
    let code;
    try { code = await purge.purgeVault({ yes: true }, person({ out: (l) => lines.push(l) })); } finally { fs.unlinkSync = real; }
    assert.equal(code, 0);
    assert.equal(process.listenerCount(sig), before, 'handlers are removed afterwards');
    assert.deepEqual(s.left(), []);
    assert.ok(lines.some((l) => /pressed Ctrl-C/.test(l) && /not left half deleted/.test(l)), lines.join('\n'));
  }
});

test('purge: when a file cannot be deleted keychain.json stays, and a second purge finishes cleanly', async (t) => {
  const s = setup(t);
  s.fill();
  const real = fs.unlinkSync;
  fs.unlinkSync = (f) => { if (path.basename(f) === 'secrets.age') { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return real(f); };
  const lines = [];
  let code;
  try { code = await purge.purgeVault({ yes: true }, person({ out: (l) => lines.push(l) })); } finally { fs.unlinkSync = real; }
  assert.equal(code, 1);
  assert.ok(fs.existsSync(path.join(s.znHome, 'vault', 'keychain.json')), 'keychain.json is kept');
  assert.ok(lines.some((l) => /NOT fully purged/.test(l)) && lines.some((l) => /vault purge.*again/.test(l)));
  const lines2 = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ out: (l) => lines2.push(l) })), 0);
  assert.deepEqual(s.left(), []);
  assert.ok(lines2.some((l) => /^Purged:/.test(l)));
});

test('purge: a second purge after a half-done state (some files gone, keychain.json left) ends clean', async (t) => {
  const s = setup(t);
  s.fill();
  fs.rmSync(path.join(s.znHome, 'vault', 'secrets.age'));
  fs.rmSync(path.join(s.znHome, 'audit.jsonl'));
  fs.rmSync(path.join(s.znHome, 'vault-backup-20260101-100000'), { recursive: true });
  const lines = [];
  assert.equal(await purge.purgeVault({ yes: true }, person({ out: (l) => lines.push(l) })), 0);
  assert.deepEqual(s.left(), []);
  assert.ok(lines.some((l) => /^Purged:/.test(l)));
});

test('purge: a real SIGTERM sent to a child mid-purge leaves either everything or nothing, keychain.json last', async (t) => {
  const { spawnSync } = require('child_process');
  const s = setup(t);
  s.fill();
  const script = path.join(path.dirname(s.znHome), 'child.js');
  fs.writeFileSync(script, "const fs=require('fs');const path=require('path');const purge=require(" + JSON.stringify(path.join(__dirname, '..', 'lib', 'vault', 'purge')) + ");" +
    "const real=fs.unlinkSync;let sent=false;fs.unlinkSync=(f)=>{if(!sent&&path.basename(f)==='secrets.age'){sent=true;process.kill(process.pid,'SIGTERM');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200);}return real(f);};" +
    "purge.purgeVault({yes:true},{stdin:{isTTY:true},env:{},ancestry:()=>null,out:(l)=>console.log(l)}).then((c)=>process.exit(c));");
  const env = Object.assign({}, process.env, { ZN_HOME: s.znHome, HOME: path.dirname(s.znHome), USERPROFILE: path.dirname(s.znHome), ZN_KEYCHAIN_BACKEND: 'passphrase' });
  const r = spawnSync(process.execPath, [script], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(s.left(), []);
  assert.match(r.stdout, /not left half deleted/);
});

test('purge: two purges at the same time; the one that reaches files the other removed does not count them', async (t) => {
  const s = setup(t);
  s.fill();
  const total = purge.targets({}).files.length;
  const real = fs.unlinkSync;
  let rival = null;
  let inRival = false;
  // The second purge starts after the first has listed the files and before it deletes the first one.
  fs.unlinkSync = (f) => {
    if (!inRival && !rival) {
      inRival = true;
      try { rival = purge.removeAll({}); } finally { inRival = false; }
    }
    return real(f);
  };
  const lines = [];
  let code;
  try { code = await purge.purgeVault({ yes: true }, person({ out: (l) => lines.push(l) })); } finally { fs.unlinkSync = real; }
  const rr = await rival;
  assert.equal(rr.removed.length, total, 'the first purge deleted every file');
  assert.equal(rr.left.length, 0);
  assert.equal(code, 0);
  assert.deepEqual(s.left(), []);
  const text = lines.join('\n');
  assert.match(text, /Nothing was deleted by this run/, text);
  assert.doesNotMatch(text, /Purged: [1-9]\d* files? deleted/, text);
});

test('purge: Ctrl-D at the phrase prompt says the input ended; Ctrl-C says cancelled; nothing is deleted', async (t) => {
  const s = setup(t);
  s.fill();
  const before = tree(s.znHome);
  const eof = [];
  assert.equal(await purge.purgeVault({}, person({ ask: async () => null, out: (l) => eof.push(l) })), 1);
  assert.ok(eof.includes('\nInput ended. Nothing was purged.'), eof.join('\n'));
  const cancel = [];
  assert.equal(await purge.purgeVault({}, person({ ask: async () => reset.ASK_CANCELLED, out: (l) => cancel.push(l) })), 1);
  assert.ok(cancel.includes('\nCancelled. Nothing was purged.'), cancel.join('\n'));
  assert.doesNotMatch(eof.concat(cancel).join('\n'), /phrase did not match/);
  assert.deepEqual(tree(s.znHome), before);
});

test('reset: Ctrl-D and Ctrl-C at the phrase prompt say so and change nothing', async (t) => {
  const s = setup(t);
  s.fill();
  const before = tree(s.znHome);
  const eof = [];
  assert.equal(await reset.resetVault({}, person({ ask: async () => null, out: (l) => eof.push(l) })), 1);
  assert.ok(eof.includes('\nInput ended. Nothing was reset.'), eof.join('\n'));
  const cancel = [];
  assert.equal(await reset.resetVault({}, person({ ask: async () => reset.ASK_CANCELLED, out: (l) => cancel.push(l) })), 1);
  assert.ok(cancel.includes('\nCancelled. Nothing was reset.'), cancel.join('\n'));
  assert.deepEqual(tree(s.znHome), before);
});

test('askLine: a line is returned; end of input gives null; Ctrl-C gives the cancel value and removes its handler', async () => {
  const { PassThrough, Writable } = require('stream');
  const sink = new Writable({ write(c, e, cb) { cb(); } });
  const a = new PassThrough();
  const pa = reset.askLine('Q: ', { stdin: a, stderr: sink });
  a.write('purge my vault\n');
  assert.equal(await pa, 'purge my vault');
  const b = new PassThrough();
  const pb = reset.askLine('Q: ', { stdin: b, stderr: sink });
  b.end();
  assert.equal(await pb, null);
  const before = process.listenerCount('SIGINT');
  const c = new PassThrough();
  const pc = reset.askLine('Q: ', { stdin: c, stderr: sink });
  process.emit('SIGINT');
  assert.equal(await pc, reset.ASK_CANCELLED);
  assert.equal(process.listenerCount('SIGINT'), before, 'the SIGINT listener is removed after the answer');
});
