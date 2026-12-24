// Tests for check-bundled-deps.js: the bundled dependencies are installed before `npm pack`.
// Each test writes a fake package directory into its own temp dir; the real node_modules is never read.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'check-bundled-deps.js');

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function fixture({ installed, pinned = '1.2.3', locked = '1.2.3', bundle = ['age-like'] }) {
  const d = mkdtempSync(join(tmpdir(), 'check-bundled-deps-'));
  dirs.push(d);
  writeFileSync(join(d, 'package.json'), JSON.stringify({
    name: 'fixture', version: '0.0.0', dependencies: { 'age-like': pinned }, bundleDependencies: bundle,
  }));
  writeFileSync(join(d, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/age-like': { version: locked } } }));
  if (installed) {
    mkdirSync(join(d, 'node_modules', 'age-like'), { recursive: true });
    writeFileSync(join(d, 'node_modules', 'age-like', 'package.json'), JSON.stringify({ name: 'age-like', version: installed }));
  }
  return d;
}

const run = (d) => spawnSync(process.execPath, [SCRIPT, d], { encoding: 'utf8' });

test('passes when the bundled dependency is installed at the pinned version', () => {
  const r = run(fixture({ installed: '1.2.3' }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /bundled dependencies OK/);
});

test('fails with a clear message when node_modules has no copy', () => {
  const r = run(fixture({ installed: null }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /age-like is not installed/);
  assert.match(r.stderr, /npm ci/);
});

test('fails when the installed version differs from package.json', () => {
  const r = run(fixture({ installed: '1.2.4', locked: '1.2.4' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /age-like is 1\.2\.4 but package\.json pins 1\.2\.3/);
});

test('fails when the installed version differs from the lockfile', () => {
  const r = run(fixture({ installed: '1.2.3', pinned: '^1.0.0', locked: '1.2.5' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /package-lock\.json has 1\.2\.5/);
});

test('fails when package.json bundles nothing', () => {
  const r = run(fixture({ installed: '1.2.3', bundle: [] }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no bundleDependencies/);
});

test('fails when a source map or TypeScript source is left in a bundled dependency', () => {
  const d = fixture({ installed: '1.2.3' });
  mkdirSync(join(d, 'node_modules', 'age-like', 'src'), { recursive: true });
  writeFileSync(join(d, 'node_modules', 'age-like', 'index.js.map'), '{}');
  writeFileSync(join(d, 'node_modules', 'age-like', 'src', 'index.ts'), 'export {}');
  const r = run(d);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /2 source map or TypeScript source file/);
});

test('accepts type declarations and licence files in a bundled dependency', () => {
  const d = fixture({ installed: '1.2.3' });
  writeFileSync(join(d, 'node_modules', 'age-like', 'index.d.ts'), 'export {}');
  writeFileSync(join(d, 'node_modules', 'age-like', 'LICENSE'), 'MIT');
  const r = run(d);
  assert.equal(r.status, 0, r.stderr);
});
