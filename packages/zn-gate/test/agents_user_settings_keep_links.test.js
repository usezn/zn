'use strict';
process.env.ZN_STATS = 'off';

// User scope: a settings file that is a link (a dotfiles setup) is updated through the link. Claude Code and
// OpenCode used to replace the link with a regular file on install and on uninstall, so the dotfiles target never
// got the change. The link stays, the target holds the content, and a target outside HOME is named in the report.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');

const skip = { skip: process.platform === 'win32' ? 'POSIX links (Windows links need extra rights)' : false };

function optsFor(home) {
  return { home, env: { HOME: home, PATH: '/usr/bin:/bin' }, mcp: false, znBin: 'zn', platform: 'linux' };
}

const isLink = (p) => fs.lstatSync(p).isSymbolicLink();

test('claude-code: a linked settings.json keeps its link on install and uninstall', skip, (t) => {
  const root = tempDir(t, 'zn-ulink-cc-');
  const home = path.join(root, 'home');
  const dots = path.join(root, 'dotfiles');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(dots);
  const target = path.join(dots, 'settings.json');
  fs.writeFileSync(target, JSON.stringify({ theme: 'dark' }) + '\n');
  const link = path.join(home, '.claude', 'settings.json');
  fs.symlinkSync(target, link);
  const cc = require('../lib/agents/claude-code');

  const r = cc.install(optsFor(home));
  assert.ok(isLink(link), 'link survives install');
  assert.equal(fs.realpathSync(link), fs.realpathSync(target));
  const after = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.ok(after.hooks && after.hooks.PreToolUse, 'target got the hooks');
  assert.ok(r.warnings.some((w) => w.startsWith('wrote ' + fs.realpathSync(target) + ' (linked from ' + link + ')')), r.warnings.join('\n'));
  assert.deepEqual(fs.readdirSync(dots).filter((n) => n.endsWith('.zn-tmp')), []);

  const u = cc.uninstall(optsFor(home));
  assert.ok(isLink(link), 'link survives uninstall');
  assert.equal(u.removed, 1);
  const gone = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(gone.theme, 'dark');
  assert.equal(gone.hooks, undefined);
  assert.ok(u.warnings.some((w) => w.includes('linked from')));
});

test('claude-code: a link to a file inside HOME is written without a note', skip, (t) => {
  const root = tempDir(t, 'zn-ulink-cc-in-');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, 'dotfiles'));
  const target = path.join(home, 'dotfiles', 'settings.json');
  fs.writeFileSync(target, '{}\n');
  const link = path.join(home, '.claude', 'settings.json');
  fs.symlinkSync(target, link);
  const r = require('../lib/agents/claude-code').install(optsFor(home));
  assert.ok(isLink(link));
  assert.ok(JSON.parse(fs.readFileSync(target, 'utf8')).hooks);
  assert.equal(r.warnings.some((w) => w.includes('linked from')), false);
});

test('claude-code: a plain settings.json still installs and uninstalls', (t) => {
  const root = tempDir(t, 'zn-ulink-cc-plain-');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const file = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ theme: 'dark' }));
  const cc = require('../lib/agents/claude-code');
  const r = cc.install(optsFor(home));
  assert.ok(!isLink(file));
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).hooks);
  assert.equal(r.warnings.some((w) => w.includes('linked from')), false);
  assert.equal(cc.uninstall(optsFor(home)).removed, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark' });
});

test('claude-code: a dangling settings.json link is still refused by the hooks command', skip, async (t) => {
  const root = tempDir(t, 'zn-ulink-cc-dangle-');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const link = path.join(home, '.claude', 'settings.json');
  fs.symlinkSync(path.join(root, 'missing.json'), link);
  let out = '';
  let err = '';
  const io = {
    cwd: root, home, env: { HOME: home, PATH: '/usr/bin:/bin' }, human: true,
    stdout: { write: (c) => { out += c; } }, stderr: { write: (c) => { err += c; } },
  };
  assert.equal(await require('../lib/broker/cli').dispatch('hooks', ['install', 'claude-code'], io), 64, out + err);
  assert.match(err, /link to a file that does not exist/);
  assert.ok(isLink(link));
});

test('opencode: a linked plugin file keeps its link on install; a plain file works as before', skip, (t) => {
  const root = tempDir(t, 'zn-ulink-oc-');
  const home = path.join(root, 'home');
  const dots = path.join(root, 'dotfiles');
  const oc = require('../lib/agents/opencode');
  fs.mkdirSync(dots);
  const plain = optsFor(home);
  // Find where the plugin lives for this home, then replace that path by a link to a dotfiles file.
  const file = oc.pluginPath(plain);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = path.join(dots, 'zn-gate.js');
  const seed = optsFor(path.join(root, 'seed'));
  oc.install(seed);
  fs.copyFileSync(oc.pluginPath(seed), target);
  fs.symlinkSync(target, file);

  const r = oc.install(plain);
  assert.ok(isLink(file), 'link survives install');
  assert.ok(fs.readFileSync(target, 'utf8').includes('// zn'), 'target holds the plugin');
  assert.ok(r.warnings.some((w) => w.startsWith('wrote ' + fs.realpathSync(target) + ' (linked from ' + file + ')')), r.warnings.join('\n'));
  assert.deepEqual(fs.readdirSync(dots).filter((n) => n.endsWith('.zn-tmp')), []);

  // Reinstall updates the target again through the link.
  fs.writeFileSync(target, fs.readFileSync(target, 'utf8') + '// stale\n');
  oc.install(plain);
  assert.ok(isLink(file));
  assert.ok(!fs.readFileSync(target, 'utf8').includes('// stale'));

  oc.uninstall(plain);
  assert.equal(fs.existsSync(file), false, 'plugin no longer loads after uninstall');

  const home2 = path.join(root, 'home2');
  const file2 = oc.pluginPath(optsFor(home2));
  oc.install(optsFor(home2));
  assert.ok(!isLink(file2));
  assert.equal(oc.uninstall(optsFor(home2)).removed, 1);
});
