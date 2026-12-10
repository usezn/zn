// Tests for add-sbom-launchers.js: launcher binaries in the npm SBOM.
// Fixture launchers are fictitious bytes in a temp folder. No network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'add-sbom-launchers.js');

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function fixture(platforms = ['linux-x64', 'linux-arm64'], component = { type: 'library', name: 'zn-gate', version: '9.9.9' }) {
  const d = mkdtempSync(join(tmpdir(), 'add-sbom-launchers-'));
  dirs.push(d);
  const native = join(d, 'native');
  for (const p of platforms) {
    mkdirSync(join(native, p), { recursive: true });
    writeFileSync(join(native, p, 'zn-hook-launcher'), `fake launcher bytes for ${p}`);
  }
  const sbom = join(d, 'zn-gate-9.9.9.cdx.json');
  writeFileSync(sbom, JSON.stringify({
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    metadata: { component },
    components: [{ type: 'library', name: 'left-pad', version: '1.3.0' }],
  }, null, 2) + '\n');
  return { native, sbom };
}

const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('both launchers, Rust std and musl are listed next to the existing components', () => {
  const { native, sbom } = fixture();
  const r = run(sbom, native, '1.99.0');
  assert.equal(r.status, 0, r.stderr);
  const comps = JSON.parse(readFileSync(sbom, 'utf8')).components;
  assert.deepEqual(comps.map((c) => c.name), ['left-pad', 'zn-hook-launcher-linux-x64', 'zn-hook-launcher-linux-arm64', 'rust-std', 'musl']);
  const x64 = comps[1];
  assert.equal(x64.type, 'application');
  assert.equal(x64.version, '9.9.9');
  assert.deepEqual(x64.licenses, [{ license: { id: 'MIT' } }]);
  assert.equal(x64.hashes[0].content, createHash('sha256').update('fake launcher bytes for linux-x64').digest('hex'));
  assert.deepEqual(comps[3].licenses, [{ expression: 'MIT OR Apache-2.0' }]);
  assert.equal(comps[3].version, '1.99.0');
  assert.deepEqual(comps[4].licenses, [{ license: { id: 'MIT' } }]);
});

test('only the launchers present are listed', () => {
  const { native, sbom } = fixture(['linux-x64']);
  assert.equal(run(sbom, native, '1.99.0').status, 0);
  const names = JSON.parse(readFileSync(sbom, 'utf8')).components.map((c) => c.name);
  assert.deepEqual(names, ['left-pad', 'zn-hook-launcher-linux-x64', 'rust-std', 'musl']);
});

test('no launcher in the folder fails and leaves the SBOM as it was', () => {
  const { native, sbom } = fixture([]);
  const before = readFileSync(sbom, 'utf8');
  const r = run(sbom, native, '1.99.0');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no zn-hook-launcher found/);
  assert.equal(readFileSync(sbom, 'utf8'), before);
});

test('--require-all passes with both launchers and fails when one is missing', () => {
  const ok = fixture();
  assert.equal(run(ok.sbom, ok.native, '1.99.0', '--require-all').status, 0);
  const one = fixture(['linux-arm64']);
  const before = readFileSync(one.sbom, 'utf8');
  const r = run(one.sbom, one.native, '1.99.0', '--require-all');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing zn-hook-launcher for linux-x64/);
  assert.equal(readFileSync(one.sbom, 'utf8'), before);
});

test('a missing or invalid Rust version fails', () => {
  const { native, sbom } = fixture();
  assert.equal(run(sbom, native).status, 2);
  for (const bad of ['', 'latest', '1.99', '1.99.0-beta']) {
    const r = run(sbom, native, bad);
    assert.ok(r.status !== 0, `accepted "${bad}"`);
  }
});

test('the component needs both name and version', () => {
  for (const component of [{ type: 'library', version: '9.9.9' }, { type: 'library', name: 'zn-gate' }]) {
    const { native, sbom } = fixture(undefined, component);
    const r = run(sbom, native, '1.99.0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /name and version are needed/);
  }
});

test('missing arguments exit 2', () => {
  assert.equal(run().status, 2);
});
