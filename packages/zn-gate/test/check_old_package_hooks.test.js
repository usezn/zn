'use strict';

// zn-gate check: hooks that an older zn-gate wrote into a package folder of a monorepo are named, with the exact
// command that removes them. The monorepo and every path here are made up.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAdapter } = require('../lib/agents');
const { check } = require('../lib/check');
const { tempDir } = require('./helpers/tmp');

const RUNNER = path.join(__dirname, '..', 'lib', 'hooks', 'runner.js');

function monorepo(t) {
  const home = tempDir(t, 'zn-oldpkg-home-');
  const root = tempDir(t, 'zn-oldpkg-repo-');
  fs.mkdirSync(path.join(root, '.git'));
  const pkg = path.join(root, 'packages', 'web app');
  fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
  const base = { home, env: { HOME: home, PATH: process.env.PATH }, nodePath: process.execPath, runnerPath: RUNNER, mcp: false };
  return { home, root, pkg, base };
}

const claude = async (ctx, cwd) => (await check({ home: ctx.home, env: ctx.base.env, cwd })).results.find((r) => r.id === 'claude-code');

test('check: hooks left in a monorepo package folder are named with the command that removes them', async (t) => {
  const m = monorepo(t);
  getAdapter('claude-code').install({ ...m.base, scope: 'project', projectDir: m.pkg });
  for (const cwd of [m.pkg, path.join(m.pkg, 'src')]) {
    const r = await claude(m, cwd);
    const note = r.notes.find((n) => /older zn-gate wrote them/.test(n));
    assert.ok(note, 'from ' + cwd);
    assert.ok(note.includes(path.join(m.pkg, '.claude', 'settings.json')));
    assert.ok(note.includes('`zn hooks uninstall claude-code --project --project-dir "' + m.pkg + '"`'));
  }
});

test('check: the named command removes them', async (t) => {
  const m = monorepo(t);
  const adapter = getAdapter('claude-code');
  adapter.install({ ...m.base, scope: 'project', projectDir: m.pkg });
  adapter.uninstall({ scope: 'project', projectDir: m.pkg, home: m.home, env: m.base.env, mcp: false });
  const r = await claude(m, m.pkg);
  assert.ok(!r.notes.some((n) => /older zn-gate wrote them/.test(n)));
});

test('check: hooks at the repository root, or in no repository, add no such note', async (t) => {
  const m = monorepo(t);
  getAdapter('claude-code').install({ ...m.base, scope: 'project', projectDir: m.root });
  assert.ok(!(await claude(m, m.pkg)).notes.some((n) => /older zn-gate wrote them/.test(n)));
  const plain = tempDir(t, 'zn-oldpkg-plain-');
  getAdapter('claude-code').install({ ...m.base, scope: 'project', projectDir: plain });
  assert.ok(!(await claude(m, plain)).notes.some((n) => /older zn-gate wrote them/.test(n)));
});

test('check: a package folder without zn hooks adds no note', async (t) => {
  const m = monorepo(t);
  fs.mkdirSync(path.join(m.pkg, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(m.pkg, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: [] } }));
  assert.ok(!(await claude(m, m.pkg)).notes.some((n) => /older zn-gate wrote them/.test(n)));
});
