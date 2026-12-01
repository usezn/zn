'use strict';

// Snapshot of the rule layers. Shared by test/rules_snapshot.test.js and
// scripts/update-rules-snapshot.js so both compute exactly the same thing.
//
// A layer is a set of source files plus the version constant that must move
// with them. The snapshot stores, per layer and version, the sorted rule ids
// and a sha256 of each file (line endings normalized to LF). Adding or
// removing a file in a layer counts as a change. The newest entry of a layer
// is its reference; older entries only show that a version was already used.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PKG = path.join(__dirname, '..', '..');
// One file per layer and version: fixtures/rules_snapshot/<layer>/<version>.json.
// Two pull requests that bump different versions add different files, so their
// snapshots never touch the same lines and merge without a conflict.
const SNAPSHOT_DIR = path.join(PKG, 'test', 'fixtures', 'rules_snapshot');
// Entries kept per layer; older ones are removed when the snapshot is regenerated.
const KEEP_ENTRIES = 5;
const VERSION_FORMAT = /^\d{4}-\d{2}-\d{2}\.\d+$/;
const UPDATE_HINT = 'run node packages/zn-gate/scripts/update-rules-snapshot.js from the repository root';
// Codes that the update script refuses to write over (unless --force).
const BLOCKING_CODES = ['unbumped', 'backwards', 'invalid'];

function load(rel) {
  return require(path.join(PKG, rel));
}

// Exported names, without the version constant. For layers that have no rule
// ids of their own (policy, command patterns, helpers), the exported API is
// the id set.
function exportedNames(mod) {
  return Object.keys(mod).filter((k) => !/_VERSION$/.test(k));
}

// Ids of every exported array whose items all carry a string `id`
// (the rule tables of lib/rules.js).
function ruleTableIds(mod) {
  const ids = [];
  for (const value of Object.values(mod)) {
    if (Array.isArray(value) && value.length > 0 && value.every((r) => r && typeof r.id === 'string')) {
      for (const r of value) ids.push(r.id);
    }
  }
  return ids;
}

const LAYERS = {
  rules: {
    files: ['lib/rules.js', 'lib/mcp-secrets.js'],
    versionFile: 'lib/rules.js',
    versionConst: 'RULES_VERSION',
    ids: () => ruleTableIds(load('lib/rules.js')),
  },
  scrub: {
    files: ['lib/scrub/patterns.js', 'lib/scrub/exact.js'],
    versionFile: 'lib/scrub/patterns.js',
    versionConst: 'SCRUB_RULES_VERSION',
    ids: () => {
      const m = load('lib/scrub/patterns.js');
      const exact = load('lib/scrub/exact.js');
      return [...m.SECRET_TYPES, ...m.PII_TYPES].concat(exportedNames(exact).map((k) => 'exact.' + k));
    },
  },
  audit: {
    files: ['lib/audit/rules.js', 'lib/audit/patterns.js', 'lib/loader-env.js'],
    versionFile: 'lib/audit/rules.js',
    versionConst: 'AUDIT_RULES_VERSION',
    ids: () => {
      const rules = load('lib/audit/rules.js');
      const patterns = load('lib/audit/patterns.js');
      return rules.RULES.map((r) => r.id).concat(exportedNames(patterns).map((k) => 'patterns.' + k));
    },
  },
  policy: {
    files: [
      'lib/hooks/policy.js',
      'lib/win-path.js',
      'lib/hooks/curl-files.js',
      'lib/broker/files.js',
      'lib/broker/markers.js',
      'lib/broker/dotenv.js',
      'lib/shell-quote.js',
      'lib/destructive.js',
      'lib/shell-vars.js',
      'lib/loader-env.js',
    ],
    versionFile: 'lib/hooks/policy.js',
    versionConst: 'POLICY_RULES_VERSION',
    ids: () => exportedNames(load('lib/hooks/policy.js')),
  },
  command: {
    files: ['lib/destructive.js', 'lib/win-path.js'],
    versionFile: 'lib/destructive.js',
    versionConst: 'COMMAND_RULES_VERSION',
    ids: () => exportedNames(load('lib/destructive.js')),
  },
};

function sha256Normalized(absFile) {
  const text = fs.readFileSync(absFile, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// Versions are YYYY-MM-DD.N. Dates compare as strings; N compares as a number,
// so 2026-10-14.10 is newer than 2026-10-14.9. Returns <0, 0 or >0.
function compareVersions(a, b) {
  const [dateA, numA] = a.split('.');
  const [dateB, numB] = b.split('.');
  if (dateA !== dateB) return dateA < dateB ? -1 : 1;
  return Number(numA) - Number(numB);
}

function computeLayer(name) {
  const def = LAYERS[name];
  const version = load(def.versionFile)[def.versionConst];
  if (typeof version !== 'string' || !VERSION_FORMAT.test(version)) {
    throw new Error(`${def.versionConst} must be exported from ${def.versionFile} as YYYY-MM-DD.N, got ${version}`);
  }
  const sha256 = {};
  for (const f of def.files) sha256[f] = sha256Normalized(path.join(PKG, f));
  return {
    version_const: def.versionConst,
    version,
    ids: def.ids().slice().sort(),
    sha256,
  };
}

function computeSnapshot() {
  const layers = {};
  for (const name of Object.keys(LAYERS)) layers[name] = computeLayer(name);
  return { layers };
}

// `dir` is for the generator's test only; everything else reads the committed fixtures.
function entryFile(name, version, dir = SNAPSHOT_DIR) {
  return path.join(dir, name, `${version}.json`);
}

// Entries of one layer, oldest version first. Files with a malformed name are ignored.
function readLayerEntries(name, root = SNAPSHOT_DIR) {
  const dir = path.join(root, name);
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const f of fs.readdirSync(dir)) {
    const m = /^(\d{4}-\d{2}-\d{2}\.\d+)\.json$/.exec(f);
    if (m) entries.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  }
  return entries.sort((a, b) => compareVersions(a.version, b.version));
}

// Returns null when no layer has any entry yet.
function readSnapshot(dir = SNAPSHOT_DIR) {
  const layers = {};
  let any = false;
  for (const name of Object.keys(LAYERS)) {
    layers[name] = readLayerEntries(name, dir);
    if (layers[name].length) any = true;
  }
  return any ? { layers } : null;
}

function writeSnapshot(snapshot, dir = SNAPSHOT_DIR) {
  for (const [name, layer] of Object.entries(snapshot.layers)) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(entryFile(name, layer.version, dir), JSON.stringify(layer, null, 2) + '\n');
    // Drop the oldest entries; nobody edits them, so deleting them cannot conflict.
    const old = readLayerEntries(name, dir).slice(0, -KEEP_ENTRIES);
    for (const e of old) fs.unlinkSync(entryFile(name, e.version, dir));
  }
}

// Returns a list of { code, message }:
//   invalid    the layer is not in the snapshot, or its snapshot version is malformed
//   unbumped   files changed but the version is the same as the snapshot's
//   backwards  files changed and the version is older than the snapshot's
//   stale      the snapshot needs regenerating (files changed with a newer version,
//              or the version moved without a file change)
//   ids        rule ids were added or removed
function compareLayer(name, entries, actual) {
  const def = LAYERS[name];
  const problems = [];
  const list = entries || [];
  const latest = list.length ? list[list.length - 1] : null;
  // Compare against the entry for this very version when there is one (so a
  // changed file with an unchanged version is "unbumped"), else the newest.
  const expected = list.find((e) => e.version === actual.version) || latest;
  if (!expected) {
    return [{ code: 'invalid', message: `layer "${name}" is missing from the snapshot: ${UPDATE_HINT}` }];
  }
  if (typeof expected.version !== 'string' || !VERSION_FORMAT.test(expected.version)) {
    return [{ code: 'invalid', message: `layer "${name}" has an invalid version in the snapshot: ${UPDATE_HINT}` }];
  }

  const changed = [];
  for (const file of Object.keys(actual.sha256)) {
    if (expected.sha256[file] === undefined) changed.push(`${file} (added to layer "${name}")`);
    else if (expected.sha256[file] !== actual.sha256[file]) changed.push(file);
  }
  for (const file of Object.keys(expected.sha256)) {
    if (actual.sha256[file] === undefined) changed.push(`${file} (removed from layer "${name}")`);
  }

  const order = compareVersions(actual.version, expected.version);
  if (changed.length) {
    for (const file of changed) {
      if (order === 0) {
        problems.push({
          code: 'unbumped',
          message: `rules changed in ${file}: bump ${def.versionConst} and run node packages/zn-gate/scripts/update-rules-snapshot.js from the repository root`,
        });
      } else if (order < 0) {
        problems.push({
          code: 'backwards',
          message: `rules changed in ${file} but ${def.versionConst} went backwards (${actual.version} is older than ${expected.version}): versions must increase`,
        });
      } else {
        problems.push({
          code: 'stale',
          message: `rules changed in ${file} and ${def.versionConst} moved to ${actual.version}: ${UPDATE_HINT}`,
        });
      }
    }
  } else if (order !== 0) {
    problems.push({
      code: 'stale',
      message: `${def.versionConst} is ${actual.version} but the snapshot has ${expected.version}: ${UPDATE_HINT}`,
    });
  }

  if (latest && compareVersions(actual.version, latest.version) < 0 && order === 0) {
    problems.push({
      code: 'backwards',
      message: `${def.versionConst} is ${actual.version} but the snapshot already has ${latest.version}: versions must increase`,
    });
  }

  const before = new Set(expected.ids);
  const now = new Set(actual.ids);
  const added = actual.ids.filter((id) => !before.has(id));
  const removed = expected.ids.filter((id) => !now.has(id));
  if (added.length || removed.length) {
    problems.push({
      code: 'ids',
      message: `rule ids changed in layer "${name}" (added: ${added.join(', ') || 'none'}; removed: ${removed.join(', ') || 'none'}): ${UPDATE_HINT}`,
    });
  }
  return problems;
}

module.exports = {
  LAYERS,
  SNAPSHOT_DIR,
  BLOCKING_CODES,
  compareVersions,
  computeLayer,
  computeSnapshot,
  readSnapshot,
  readLayerEntries,
  writeSnapshot,
  compareLayer,
};
