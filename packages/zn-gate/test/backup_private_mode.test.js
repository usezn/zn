'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cfg = require('../lib/agents/config-file');
const claude = require('../lib/agents/claude-code');

const posix = process.platform !== 'win32';
const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'zn-bak-'));

test('backup is private even when the settings file is world-readable', { skip: !posix }, () => {
  const d = tmp();
  const f = path.join(d, 'settings.json');
  fs.writeFileSync(f, '{"env":{"TOKEN":"x"}}', { mode: 0o644 });
  fs.chmodSync(f, 0o644);
  const dest = cfg.backup(f);
  assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(dest, 'utf8'), '{"env":{"TOKEN":"x"}}');
  fs.rmSync(d, { recursive: true, force: true });
});

test('backup copies in the same second get distinct names and all stay private', { skip: !posix }, () => {
  const d = tmp();
  const f = path.join(d, 'settings.json');
  fs.writeFileSync(f, '{}', { mode: 0o644 });
  const names = new Set();
  for (let i = 0; i < 3; i++) names.add(cfg.backup(f));
  assert.equal(names.size, 3);
  for (const n of names) assert.equal(fs.statSync(n).mode & 0o777, 0o600);
  fs.rmSync(d, { recursive: true, force: true });
});

test('backup does not follow a link planted at the backup name', { skip: !posix }, () => {
  const d = tmp();
  const f = path.join(d, 'settings.json');
  const victim = path.join(d, 'victim.txt');
  fs.writeFileSync(f, '{"a":1}');
  fs.writeFileSync(victim, 'keep');
  const real = Date;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  for (const s of [stamp, new Date(Date.now() + 1000).toISOString().replace(/[-:]/g, '').replace(/\..+/, '')]) {
    fs.symlinkSync(victim, f + '.bak-zn-' + s);
  }
  const dest = cfg.backup(f);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
  assert.ok(!fs.lstatSync(dest).isSymbolicLink());
  void real;
  fs.rmSync(d, { recursive: true, force: true });
});

test('backup works on every platform and returns null without a file', () => {
  const d = tmp();
  const f = path.join(d, 'settings.json');
  assert.equal(cfg.backup(f), null);
  fs.writeFileSync(f, '{}');
  const dest = cfg.backup(f);
  assert.ok(fs.existsSync(dest));
  if (posix) assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
  fs.rmSync(d, { recursive: true, force: true });
});

test('install then uninstall of the Claude Code adapter leaves only private backups', () => {
  const home = tmp();
  const cwd = tmp();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const f = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(f, '{"env":{"TOKEN":"x"}}\n', { mode: 0o644 });
  if (posix) fs.chmodSync(f, 0o644);
  const opts = {
    scope: 'user', projectDir: cwd, home, env: { HOME: home, USERPROFILE: home, PATH: '' },
    nodePath: process.execPath, runnerPath: path.join(__dirname, '..', 'lib', 'hooks', 'runner.js'), mcp: false,
  };
  claude.install(opts);
  claude.uninstall(opts);
  const dir = path.join(home, '.claude');
  const baks = fs.readdirSync(dir).filter((n) => n.includes('.bak-zn-'));
  assert.ok(baks.length >= 1, 'a backup exists after uninstall');
  if (posix) for (const n of baks) assert.equal(fs.statSync(path.join(dir, n)).mode & 0o777, 0o600, n);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});
