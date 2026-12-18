// Edge cases for check-sbom.js and sbom-serial.js with fictitious SBOMs (example names only).
// Licence cases use the fictitious ids Fictional-1.0 and Fictional-exception, which are not on
// .github/license-allowlist.txt, so they are refused.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const CHECK = join(here, 'check-sbom.js');
const SERIAL = join(here, 'sbom-serial.js');
const GOOD_SERIAL = 'urn:uuid:6f1c2e0a-8b7d-5c3e-9a4f-1e2d3c4b5a69';
const FILE_NAME = 'zn-gate-9.9.9.cdx.json';

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir() {
  const d = mkdtempSync(join(tmpdir(), 'sbom-edges-'));
  dirs.push(d);
  return d;
}

function bom(extra = {}) {
  const base = {
    $schema: 'http://cyclonedx.org/schema/bom-1.6.schema.json',
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: GOOD_SERIAL,
    version: 1,
    metadata: { component: { type: 'library', name: 'zn-gate', version: '9.9.9' } },
    components: [{ type: 'library', name: '@example/left-pad', version: '1.0.0', licenses: [{ license: { id: 'MIT' } }] }],
  };
  const merged = { ...base, ...extra };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return merged;
}

function sbomFile(content) {
  const path = join(tempDir(), FILE_NAME);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

function runCheck(file, version = '9.9.9') {
  return spawnSync(process.execPath, [CHECK, file, version], { encoding: 'utf8' });
}

// --- check-sbom.js ------------------------------------------------------------------------

test('an empty object is refused: it is not a CycloneDX document', () => {
  const r = runCheck(sbomFile({}));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bomFormat is not CycloneDX/);
  assert.match(r.stderr, /metadata\.component is missing/);
});

test('a JSON array is refused, not read as a bom', () => {
  const r = runCheck(sbomFile([]));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bomFormat is not CycloneDX/);
});

test('a bare JSON null exits 1 (an uncaught TypeError, not a readable error)', () => {
  const r = runCheck(sbomFile('null'));
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /zn-gate/);
});

test('a bomFormat in lower case is refused', () => {
  const r = runCheck(sbomFile(bom({ bomFormat: 'cyclonedx' })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bomFormat is not CycloneDX/);
});

test('specVersion given as a number (1.6) is refused, not coerced', () => {
  const r = runCheck(sbomFile(bom({ specVersion: 1.6 })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /specVersion is 1\.6, not 1\.6/);
});

// Licence policy: the ids in .github/license-allowlist.txt (MIT, BSD-3-Clause, BSD-2-Clause,
// Apache-2.0, ISC, Unicode-3.0, Zlib); OR needs one allowed branch, AND needs all of them.
const comp = (name, extra = {}) => ({ type: 'library', name, version: '1.0.0', ...extra });

test('an OR expression with one allowed branch passes', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/dual', { licenses: [{ expression: '(MIT OR GPL-3.0)' }] })] })));
  assert.equal(r.status, 0, r.stderr);
});

test('an AND expression needs every id allowed: a denied part fails and is named', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/both', { licenses: [{ expression: 'MIT AND GPL-3.0' }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[0\] @example\/both@1\.0\.0: licence "MIT AND GPL-3\.0" is not allowed \(not on the allowlist: GPL-3\.0\)/);
});

test('an entry with both an allowed expression and a denied licence id fails', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/mixed', { licenses: [{ expression: 'MIT', license: { id: 'GPL-3.0' } }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[0\] @example\/mixed@1\.0\.0: licence entry has both an expression and a license object/);
});

test('an OR expression with no allowed branch fails', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/none', { licenses: [{ expression: 'GPL-3.0 OR Fictional-1.0' }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /licence "GPL-3\.0 OR Fictional-1\.0" is not allowed/);
});

test('a WITH exception passes only as Apache-2.0 WITH LLVM-exception, the pair deny.toml documents', () => {
  const ok = runCheck(sbomFile(bom({ components: [comp('@example/llvm', { licenses: [{ expression: 'Apache-2.0 WITH LLVM-exception' }] })] })));
  assert.equal(ok.status, 0, ok.stderr);
  const deniedBase = runCheck(sbomFile(bom({ components: [comp('@example/llvm', { licenses: [{ expression: 'GPL-3.0 WITH LLVM-exception' }] })] })));
  assert.equal(deniedBase.status, 1);
  // MIT is allowed, but LLVM-exception is accepted only on Apache-2.0.
  const otherBase = runCheck(sbomFile(bom({ components: [comp('@example/llvm', { licenses: [{ expression: 'MIT WITH LLVM-exception' }] })] })));
  assert.equal(otherBase.status, 1);
  assert.match(otherBase.stderr, /licence "MIT WITH LLVM-exception" is not allowed \(unsupported base and exception pair: MIT WITH LLVM-exception\)/);
  const otherException = runCheck(sbomFile(bom({ components: [comp('@example/exc', { licenses: [{ expression: 'MIT WITH Fictional-exception' }] })] })));
  assert.equal(otherException.status, 1);
});

test('a component with no licence field fails and is named', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/no-licence')] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[0\] @example\/no-licence@1\.0\.0: no licence field/);
});

test('an empty licences list fails the same way as a missing one', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/empty', { licenses: [] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no licence field/);
});

test('an SPDX id that is not on the allowlist fails and is named', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/odd', { licenses: [{ license: { id: 'Fictional-1.0' } }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[0\] @example\/odd@1\.0\.0: licence "Fictional-1\.0" is not allowed \(not on the allowlist: Fictional-1\.0\)/);
});

test('a licence named by its free text instead of an SPDX id fails', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/named', { licenses: [{ license: { name: 'MIT License' } }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /licence entry has no SPDX id or expression/);
});

test('an unreadable expression fails rather than passing', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/broken', { licenses: [{ expression: '(MIT OR' }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is not a readable SPDX expression/);
});

test('every licence entry of a component must pass', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/two', { licenses: [{ license: { id: 'MIT' } }, { license: { id: 'Fictional-1.0' } }] })] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Fictional-1\.0/);
});

test('a duplicate component (same name and version twice) fails and names the first one', () => {
  const dup = comp('@example/dup', { version: '2.0.0' });
  const r = runCheck(sbomFile(bom({ components: [dup, { ...dup }] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[1\] @example\/dup@2\.0\.0 duplicates components\[0\] \(the same name and version\)/);
});

test('a duplicate bom-ref fails even when the versions differ', () => {
  const r = runCheck(sbomFile(bom({
    components: [comp('@example/a', { 'bom-ref': 'ref-1' }), comp('@example/b', { version: '3.0.0', 'bom-ref': 'ref-1' })],
  })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[1\] @example\/b@3\.0\.0 duplicates components\[0\] \(the same bom-ref\)/);
});

test('a duplicate purl fails even when the names differ', () => {
  const r = runCheck(sbomFile(bom({
    components: [comp('@example/a', { purl: 'pkg:npm/%40example/a@1.0.0' }), comp('alias', { purl: 'pkg:npm/%40example/a@1.0.0' })],
  })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[1\] alias@1\.0\.0 duplicates components\[0\] \(the same purl\)/);
});

test('non-object entries in components fail and are named by position', () => {
  const r = runCheck(sbomFile(bom({ components: [comp('@example/ok'), null, 'left-pad', ['x']] })));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /components\[1\] is not an object \(it is null\)/);
  assert.match(r.stderr, /components\[2\] is not an object \(it is a string\)/);
  assert.match(r.stderr, /components\[3\] is not an object \(it is an array\)/);
});

test('an SBOM with an empty components list passes with zero dependencies (decided)', () => {
  const r = runCheck(sbomFile(bom({ components: [] })));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /, 0 dependencies/);
});

// --- sbom-serial.js -----------------------------------------------------------------------

function serialFixture(content) {
  const dir = tempDir();
  const sbom = join(dir, FILE_NAME);
  const artifact = join(dir, 'zn-gate-9.9.9.tgz');
  writeFileSync(sbom, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
  writeFileSync(artifact, 'fictitious artifact bytes');
  return { sbom, artifact };
}

test('sbom-serial refuses an empty object: no metadata.component to name the serial', () => {
  const { sbom, artifact } = serialFixture({});
  const r = spawnSync(process.execPath, [SERIAL, sbom, artifact], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /metadata\.component name and version are needed/);
});

test('sbom-serial refuses an empty component name', () => {
  const { sbom, artifact } = serialFixture(bom({ metadata: { component: { name: '', version: '9.9.9' } } }));
  const r = spawnSync(process.execPath, [SERIAL, sbom, artifact], { encoding: 'utf8' });
  assert.equal(r.status, 1);
});

test('sbom-serial refuses a missing artifact without writing the SBOM', () => {
  const { sbom } = serialFixture(bom({ serialNumber: undefined }));
  const before = readFileSync(sbom, 'utf8');
  const r = spawnSync(process.execPath, [SERIAL, sbom, join(tempDir(), 'absent.tgz')], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(sbom, 'utf8'), before, 'the SBOM must not change on failure');
});

test('sbom-serial keeps duplicate components as they are (it only touches the serial)', () => {
  const dup = { type: 'library', name: '@example/dup', version: '2.0.0' };
  const { sbom, artifact } = serialFixture(bom({ components: [dup, { ...dup }] }));
  const r = spawnSync(process.execPath, [SERIAL, sbom, artifact], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(readFileSync(sbom, 'utf8'));
  assert.equal(out.components.length, 2);
});
