// Edge cases for check-sbom.js and sbom-serial.js with fictitious SBOMs (example names only).
// Cases with `todo` are findings: the script accepts input that the project has not decided
// to accept. The todo reason names the finding; remove the marker when the decision is made.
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
const FINDING_NO_LICENCE_CHECK = 'check-sbom.js never reads component licences, so licence policy is not applied to SBOMs';
const FINDING_DUPLICATES = 'check-sbom.js and the dependency count do not reject duplicate or malformed components';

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

test('a component with a dependency licence in SPDX expression form passes without any licence check', { todo: FINDING_NO_LICENCE_CHECK }, () => {
  const r = runCheck(sbomFile(bom({
    components: [{ type: 'library', name: '@example/dual', version: '1.0.0', licenses: [{ expression: '(MIT OR GPL-3.0)' }] }],
  })));
  assert.notEqual(r.status, 0, 'a denied licence should fail the SBOM check');
});

test('a component with no licence field at all passes', { todo: FINDING_NO_LICENCE_CHECK }, () => {
  const r = runCheck(sbomFile(bom({
    components: [{ type: 'library', name: '@example/no-licence', version: '1.0.0' }],
  })));
  assert.notEqual(r.status, 0, 'a component without a licence should fail the SBOM check');
});

test('a component with an unknown SPDX id passes without any licence check', { todo: FINDING_NO_LICENCE_CHECK }, () => {
  const r = runCheck(sbomFile(bom({
    components: [{ type: 'library', name: '@example/odd', version: '1.0.0', licenses: [{ license: { id: 'Fictional-1.0' } }] }],
  })));
  assert.notEqual(r.status, 0, 'an unknown SPDX id should fail the SBOM check');
});

test('a duplicate component (same name and version twice) passes and is counted twice', { todo: FINDING_DUPLICATES }, () => {
  const dup = { type: 'library', name: '@example/dup', version: '2.0.0' };
  const r = runCheck(sbomFile(bom({ components: [dup, { ...dup }] })));
  assert.notEqual(r.status, 0, 'a duplicated component should fail the SBOM check');
});

test('a components list holding a non-object entry passes and is counted', { todo: FINDING_DUPLICATES }, () => {
  const r = runCheck(sbomFile(bom({ components: [null, 'left-pad'] })));
  assert.notEqual(r.status, 0, 'malformed components should fail the SBOM check');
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
