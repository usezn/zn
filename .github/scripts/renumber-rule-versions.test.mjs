// Tests for renumber-rule-versions.mjs: run with `node --test .github/scripts/renumber-rule-versions.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SPECS, checkVersions, extractVersion } from './check-rule-versions.mjs';
import { nextVersion, planRenumber, rewriteVersion, main } from './renumber-rule-versions.mjs';

const all = (v) => Object.fromEntries(SPECS.map((s) => [s.id, v]));
const TODAY = '2026-10-23';
const plan = (o) => planRenumber({ head: all('2026-10-22.5'), base: all('2026-10-22.5'), others: [all('2026-10-22.5')], changedFiles: [], today: TODAY, ...o });
const spec = (id) => SPECS.find((s) => s.id === id);

test('nextVersion: a new day starts at .1, the same or a later date takes the next number', () => {
  assert.equal(nextVersion(['2026-10-22.9', '2026-10-22.10'], TODAY), '2026-10-23.1');
  assert.equal(nextVersion(['2026-10-23.9', '2026-10-23.10'], TODAY), '2026-10-23.11');
  assert.equal(nextVersion(['2026-10-24.2'], TODAY), '2026-10-24.3');
  assert.equal(nextVersion([null, 'garbage'], TODAY), '2026-10-23.1');
});

test('nothing changes when no layer file changed, or the version is already free', () => {
  assert.deepEqual(plan({ others: [all('2026-10-23.4')], changedFiles: ['README.md'] }), []);
  assert.deepEqual(plan({ head: { ...all('2026-10-22.5'), 'node:AUDIT_RULES_VERSION': '2026-10-23.1' }, changedFiles: ['packages/zn-gate/lib/audit/rules.js'] }), []);
});

test('a version the base branch or another branch took since is renumbered past the newest of them', () => {
  const head = { ...all('2026-10-22.5'), 'node:AUDIT_RULES_VERSION': '2026-10-23.1' };
  const at = (v) => ({ ...all('2026-10-22.5'), 'node:AUDIT_RULES_VERSION': v });
  const changedFiles = ['packages/zn-gate/lib/audit/rules.js'];
  assert.deepEqual(plan({ head, others: [at('2026-10-23.1')], changedFiles }), [{ id: 'node:AUDIT_RULES_VERSION', from: '2026-10-23.1', to: '2026-10-23.2' }]);
  assert.deepEqual(plan({ head, others: [at('2026-10-23.1'), at('2026-10-23.7')], changedFiles }), [{ id: 'node:AUDIT_RULES_VERSION', from: '2026-10-23.1', to: '2026-10-23.8' }]);
});

test('Node and Python constants that must agree move together, also when only one side changed', () => {
  const p = plan({ changedFiles: ['packages/zn-gate-py/src/zn_gate/rules.py'] });
  assert.deepEqual(p.map((x) => [x.id, x.to]), [['node:RULES_VERSION', '2026-10-23.1'], ['py:RULES_VERSION', '2026-10-23.1']]);
  const q = plan({ head: { ...all('2026-10-22.5'), 'node:RULES_VERSION': '2026-10-23.2', 'py:RULES_VERSION': '2026-10-23.3' }, changedFiles: ['packages/zn-gate/lib/rules.js'] });
  assert.deepEqual(q.map((x) => x.to), ['2026-10-23.4', '2026-10-23.4']);
});

test('the plan satisfies the version check', () => {
  const changedFiles = ['packages/zn-gate/lib/destructive.js', 'packages/zn-gate-py/src/zn_gate/destructive.py', 'packages/zn-gate/lib/win-path.js'];
  const tip = all('2026-10-23.2');
  const head = { ...all('2026-10-22.5') };
  for (const p of plan({ others: [tip], changedFiles })) head[p.id] = p.to;
  assert.deepEqual(checkVersions({ head, base: all('2026-10-22.5'), tip, changedFiles }), []);
});

test('rewriteVersion edits the constant and its comment, keeps CRLF and longer numbers', () => {
  const js = spec('node:RULES_VERSION');
  const text = " * RULES_VERSION: 2026-10-22.1\r\nconst RULES_VERSION = '2026-10-22.1';\r\n// see 2026-10-22.1 and RULES_VERSION: 2026-10-22.10\r\nconst SCRUB_RULES_VERSION = '2026-10-22.1';\r\n";
  assert.equal(rewriteVersion(text, js, '2026-10-22.1', '2026-10-23.2'),
    " * RULES_VERSION: 2026-10-23.2\r\nconst RULES_VERSION = '2026-10-23.2';\r\n// see 2026-10-22.1 and RULES_VERSION: 2026-10-22.10\r\nconst SCRUB_RULES_VERSION = '2026-10-22.1';\r\n");
  assert.throws(() => rewriteVersion(text, js, '2026-10-22.9', '2026-10-23.2'), /is not 2026-10-22\.9/);
});

test('command line: two branches that took the same version, in a scratch repository', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'renumber-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8' });
  const put = (f, s) => { mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); writeFileSync(path.join(root, f), s); };
  const audit = spec('node:AUDIT_RULES_VERSION');
  const entry = (v) => `packages/zn-gate/test/fixtures/rules_snapshot/audit/${v}.json`;
  const files = {};
  for (const s of SPECS) files[s.versionFile] = (files[s.versionFile] || '') + `${s.lang === 'py' ? '' : 'const '}${s.constName} = '2026-10-22.5'${s.lang === 'py' ? '' : ';'}\n`;
  for (const [f, s] of Object.entries(files)) put(f, s);
  git('init', '-q', '-b', 'base'); git('add', '.'); git('commit', '-q', '-m', 'base');
  const bump = (v, extra) => { put(audit.versionFile, files[audit.versionFile].replace('2026-10-22.5', v) + extra); put(entry(v), '{}'); git('add', '.'); git('commit', '-q', '-m', v); };
  git('checkout', '-q', '-b', 'mine'); bump('2026-10-23.2', '// mine\n');
  git('checkout', '-q', '-b', 'other', 'base'); bump('2026-10-23.3', '// other\n');
  git('checkout', '-q', 'base'); bump('2026-10-23.2', '// merged first\n'); rmSync(path.join(root, entry('2026-10-23.2'))); git('commit', '-q', '-am', 'no entry');
  git('checkout', '-q', 'mine');
  const run = (...a) => { const out = []; const rc = main(['node', 'x', ...a], { root, today: TODAY, log: (s) => out.push(s), error: (s) => out.push(s) }); return { rc, out: out.join('\n') }; };
  const now = () => extractVersion(readFileSync(path.join(root, audit.versionFile), 'utf8'), audit);

  assert.match(run('base').out, /node:AUDIT_RULES_VERSION: 2026-10-23\.2 -> 2026-10-23\.3\nNothing written/);
  assert.equal(now(), '2026-10-23.2');
  const r = run('base', '--also', 'other', '--write');
  assert.equal(r.rc, 0, r.out);
  assert.equal(now(), '2026-10-23.4');
  assert.equal(existsSync(path.join(root, entry('2026-10-23.2'))), false, 'the entry only this branch has is removed');
  assert.match(run('base', '--also', 'other').out, /nothing to renumber/);
  assert.equal(run('no-such-ref').rc, 2);
  for (const bad of [[], ['base', '--also'], ['base', '--wat'], ['base', 'second']]) assert.equal(run(...bad).rc, 2, bad.join(' '));
});
