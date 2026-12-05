'use strict';
// evidence: honest chain wording and tip hash in --verify, `evidence pack --check`, and pack hygiene
// (modes 0600/0700 whatever the umask, no log copy in the system temporary folder, summary counts keyed by
// rule names such as "constructor" and "__proto__"). Temporary folders and invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const evidence = require('../lib/evidence');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');
const GENESIS = '0'.repeat(64);
const NL = String.fromCharCode(10);
const POSIX = process.platform !== 'win32';

function buildLedger(file, specs) {
  let prev = GENESIS;
  const lines = [];
  specs.forEach((spec, i) => {
    const base = { id: `ev_test_${i}`, ...spec, prev_hash: prev };
    const hash = crypto.createHash('sha256').update(prev + ':' + JSON.stringify(base)).digest('hex');
    lines.push(JSON.stringify({ ...base, record_hash: hash }));
    prev = hash;
  });
  fs.writeFileSync(file, lines.join(NL) + NL);
  return { lines, tip: prev };
}

const rec = (timestamp, extra = {}) => ({
  timestamp, agent_environment: 'agent-a', phase: 'tool-call', tool_name: 'shell', payload_sha256: '0'.repeat(64),
  payload_preview: 'preview for ' + timestamp, verdict: 'allow', rule: null, reason: null, confidence: 1, latency_us: 3, engine: 'e',
  ...extra,
});

const SPECS = [
  rec('2026-11-01T10:00:00.000Z'),
  rec('2026-11-02T00:00:00.000Z', { verdict: 'block', rule: 'R-SHELL-1' }),
  rec('2026-11-03T23:59:59.999Z', { rule: 'R-NET-2' }),
];

function setup(t, specs = SPECS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-honest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const log = path.join(home, 'evidence.jsonl');
  const built = buildLedger(log, specs);
  return { dir, home, log, ...built, out: path.join(dir, 'pack') };
}

function run(home, args, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, 'evidence', ...args], {
    env: { ...process.env, ZN_HOME: home, ...extraEnv }, encoding: 'utf8', timeout: 60000,
  });
}

test('--verify says the chain is intact, prints the tip hash and the limit, and never says IMMUTABLE', (t) => {
  const s = setup(t);
  const r = run(s.home, ['--verify']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /CHAIN INTACT \(no record was changed or removed in the middle\)/);
  assert.ok(r.stdout.includes(`Tip Hash      : ${s.tip}`), r.stdout);
  assert.match(r.stdout, /This does not prove the log was not cut short or rewritten as a whole/);
  assert.match(r.stdout, /Total Records : 3/);
  assert.equal(/IMMUTABLE|ALL SHA-256 HASHES VERIFIED/.test(r.stdout), false);
});

test('--verify on an empty log has no tip, and a cut at a record boundary still verifies (the limit the note names)', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.log, s.lines.slice(0, 2).join(NL) + NL);
  const r = run(s.home, ['--verify']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Total Records : 2/);
  assert.equal(r.stdout.includes(s.tip), false, 'the tip changed, so a copy of the old tip would show the cut');
  fs.writeFileSync(s.log, '');
  const e = run(s.home, ['--verify']);
  assert.match(e.stdout, /Tip Hash      : \(none: the log is empty\)/);
});

test('pack output says "intact" with the tip and the limit, not VERIFIED', (t) => {
  const s = setup(t);
  const r = run(s.home, ['pack', '--out', s.out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /chain intact \(3 records in the log, tip [0-9a-f]{64}\)\. Intact means no record was changed or removed in the middle/);
  assert.ok(r.stdout.includes(s.tip));
  assert.equal(/VERIFIED/.test(r.stdout), false);
  const chain = JSON.parse(fs.readFileSync(path.join(s.out, 'chain.json'), 'utf8'));
  assert.equal(chain.tip_record_hash, s.tip);
  const readme = fs.readFileSync(path.join(s.out, 'README.txt'), 'utf8');
  assert.match(readme, /evidence pack --check/);
  assert.match(readme, /Compare its "Tip Hash" and "Total Records" with "tip_record_hash" and "records" in chain\.json/);
  assert.match(readme, /does not show that the log was not cut short or rewritten as a whole/);
});

test('pack --check: a good pack passes and prints the tip hash and the manifest sha256', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out, '--include-preview']).status, 0);
  const r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Pack files match manifest\.json/);
  assert.match(r.stdout, /Record hashes recomputed from the pack: 3\./);
  assert.ok(r.stdout.includes(`Tip hash when the pack was made: ${s.tip}`));
  const m = crypto.createHash('sha256').update(fs.readFileSync(path.join(s.out, 'manifest.json'))).digest('hex');
  assert.ok(r.stdout.includes(`manifest.json sha256: ${m}`));
  assert.match(r.stdout, /does not show that the log was not cut short or rewritten as a whole/);
});

test('pack --check: a pack without previews passes the files and says hashes cannot be recomputed', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out]).status, 0);
  const r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /cannot be recomputed from the pack/);
});

test('pack --check: an edited records file, a changed record with the manifest redone, an extra file and a missing manifest all fail', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out, '--include-preview']).status, 0);
  const records = path.join(s.out, 'records.jsonl');
  const original = fs.readFileSync(records);
  // 1. A byte changed after the pack was made.
  fs.writeFileSync(records, original.toString('utf8').replace('R-NET-2', 'R-NET-3'));
  let r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /records\.jsonl: sha256 does not match manifest\.json/);
  // 2. The record is changed and the manifest is redone to match: the record hash no longer fits its content.
  const manifestPath = path.join(s.out, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const buf = fs.readFileSync(records);
  manifest.files['records.jsonl'] = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest) + NL);
  r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /record ev_test_2: its hash does not match its content/);
  // 3. An extra file.
  fs.writeFileSync(records, original);
  manifest.files['records.jsonl'] = { sha256: crypto.createHash('sha256').update(original).digest('hex'), bytes: original.length };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest) + NL);
  assert.equal(run(s.home, ['pack', '--check', s.out]).status, 0);
  fs.writeFileSync(path.join(s.out, 'extra.txt'), 'x');
  r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /extra\.txt is in the folder but not in manifest\.json/);
  fs.rmSync(path.join(s.out, 'extra.txt'));
  // 4. No manifest: the pack is incomplete. A folder that is not there is refused too.
  fs.rmSync(manifestPath);
  r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /manifest\.json is missing or unreadable/);
  r = run(s.home, ['pack', '--check', path.join(s.dir, 'nope')]);
  assert.equal(r.status, 1);
});

test('pack --check: a date range still passes; chain.json counts must match the records', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out, '--include-preview', '--since', '2026-11-01', '--until', '2026-11-03']).status, 0);
  assert.equal(run(s.home, ['pack', '--check', s.out]).status, 0);
  const s2 = setup(t);
  assert.equal(run(s2.home, ['pack', '--out', s2.out]).status, 0);
  const chainPath = path.join(s2.out, 'chain.json');
  const chain = JSON.parse(fs.readFileSync(chainPath, 'utf8'));
  chain.range_records = 99;
  const text = JSON.stringify(chain) + NL;
  fs.writeFileSync(chainPath, text);
  const manifestPath = path.join(s2.out, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.files['chain.json'] = { sha256: crypto.createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest) + NL);
  const r = run(s2.home, ['pack', '--check', s2.out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has 3 records but chain\.json says 99/);
});

test('pack files are 0600 and the folder 0700 even with umask 0 and for a folder that already exists', { skip: !POSIX && 'POSIX file and folder modes (0600/0700)' }, (t) => {
  const s = setup(t);
  const old = process.umask(0);
  try {
    evidence.writeEvidencePack(s.out, { generator: 'test', includePreview: true }, s.log);
    fs.mkdirSync(path.join(s.dir, 'pack2'), { mode: 0o755 });
    fs.chmodSync(path.join(s.dir, 'pack2'), 0o755);
    evidence.writeEvidencePack(path.join(s.dir, 'pack2'), { generator: 'test' }, s.log);
  } finally {
    process.umask(old);
  }
  for (const out of [s.out, path.join(s.dir, 'pack2')]) {
    assert.equal(fs.statSync(out).mode & 0o777, 0o700, out);
    for (const f of fs.readdirSync(out)) assert.equal(fs.statSync(path.join(out, f)).mode & 0o777, 0o600, f);
  }
});

test('the log copy is made in zn\'s private folder, never next to the pack or in the temporary folder, and nothing is left behind', (t) => {
  const s = setup(t);
  const tmp = path.join(s.dir, 'tmpdir');
  fs.mkdirSync(tmp);
  const work = path.join(s.home, 'tmp');
  const parent = path.join(s.dir, 'elsewhere');
  fs.mkdirSync(parent);
  const out = path.join(parent, 'pack');
  const r = run(s.home, ['pack', '--out', out], { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(tmp), [], 'the system temporary folder was not used');
  assert.deepEqual(fs.readdirSync(parent), ['pack'], 'nothing else was made next to the pack folder');
  assert.deepEqual(fs.readdirSync(s.dir).filter((n) => n.startsWith('.zn-pack-') || n.startsWith('pack-')), []);
  assert.deepEqual(fs.readdirSync(work), [], 'the copy was removed');
  if (POSIX) assert.equal(fs.statSync(work).mode & 0o777, 0o700);
  // A pack folder whose parent does not exist yet: the copy is still in zn's folder.
  const deep = path.join(s.dir, 'a', 'b', 'pack');
  const r2 = run(s.home, ['pack', '--out', deep], { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'a', 'b')), ['pack']);
  assert.deepEqual(fs.readdirSync(work), []);
});

test('privateWorkDir: the folder is 0700 under the log folder, and pack-* folders older than an hour are removed', (t) => {
  const s = setup(t);
  const { privateWorkDir } = require('../lib/evidence_pack');
  const work = path.join(s.home, 'tmp');
  fs.mkdirSync(work);
  const old = path.join(work, 'pack-old');
  const fresh = path.join(work, 'pack-fresh');
  const other = path.join(work, 'keep-me');
  for (const d of [old, fresh, other]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'x'), 'x'); }
  const twoHours = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(old, twoHours, twoHours);
  fs.utimesSync(other, twoHours, twoHours);
  const made = privateWorkDir(s.log);
  assert.equal(path.dirname(made), work);
  assert.ok(path.basename(made).startsWith('pack-'));
  if (POSIX) assert.equal(fs.statSync(made).mode & 0o777, 0o700);
  assert.equal(fs.existsSync(old), false, 'the stale copy was removed');
  assert.equal(fs.existsSync(fresh), true, 'a recent copy is kept');
  assert.equal(fs.existsSync(other), true, 'a folder with another name is never touched');
});

test('evidence --check without pack, and pack --check with --out, are refused with exit 2', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out]).status, 0);
  let r = run(s.home, ['--check', s.out]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--check DIR works only with evidence pack/);
  r = run(s.home, ['pack', '--check', s.out, '--out', path.join(s.dir, 'other')]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /cannot be used with --out/);
  assert.equal(fs.existsSync(path.join(s.dir, 'other')), false);
  assert.equal(run(s.home, ['pack', '--check', s.out]).status, 0);
});

test('summary counts: rule names that are Object.prototype keys are ordinary keys', (t) => {
  const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', '10', '2'];
  const s = setup(t, names.map((n, i) => rec(`2026-11-0${i + 1}T10:00:00.000Z`, { rule: n, agent_environment: n, verdict: i % 2 ? 'block' : 'allow' })));
  const r = run(s.home, ['pack', '--out', s.out]);
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(path.join(s.out, 'summary.json'), 'utf8');
  const keys = [...names].sort();
  const expectedRules = '{' + keys.map((k) => JSON.stringify(k) + ':1').join(',') + '}';
  assert.ok(text.includes(`"rules":${expectedRules},`) || text.includes(`"rules":${expectedRules}}`), text);
  assert.ok(text.includes(`"agents":${expectedRules}`), text);
  assert.ok(text.includes('"__proto__":1'));
  assert.ok(text.includes('"constructor":1'));
  assert.equal(text.includes('function'), false);
  // Compact bytes are fixed: the Python package writes this exact text (see its test).
  assert.equal(text, `${text.slice(0, text.indexOf('"verdicts"'))}"verdicts":{"allow":4,"block":3},"agents":${expectedRules},"rules":${expectedRules}}${NL}`);
});

test('pack --check: a manifest.json with bytes that are not valid UTF-8 is unreadable and has no sha256 (same as the Python package)', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out]).status, 0);
  const manifestPath = path.join(s.out, 'manifest.json');
  // A valid manifest with one invalid byte (0xff) inside a string value that the check does not look at.
  const bad = Buffer.concat([Buffer.from('{"extra":"', 'utf8'), Buffer.from([0xff]), Buffer.from('",' + fs.readFileSync(manifestPath, 'utf8').slice(1), 'utf8')]);
  fs.writeFileSync(manifestPath, bad);
  const r = run(s.home, ['pack', '--check', s.out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /manifest\.json is missing or unreadable/);
  assert.equal(/manifest\.json sha256/.test(r.stdout), false);
  const res = evidence.checkEvidencePack(s.out);
  assert.equal(res.ok, false);
  assert.equal(res.manifest_sha256, null);
});

test('a pack into an existing folder that is open to others and cannot be closed is refused and writes nothing', { skip: !POSIX && 'POSIX folder modes (0700)' }, (t) => {
  const s = setup(t);
  fs.mkdirSync(s.out);
  fs.chmodSync(s.out, 0o755);
  const real = fs.chmodSync;
  fs.chmodSync = () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); };
  let err;
  try {
    evidence.writeEvidencePack(s.out, { generator: 'test' }, s.log);
  } catch (e) {
    err = e;
  } finally {
    fs.chmodSync = real;
  }
  assert.ok(err, 'the pack stopped');
  assert.match(err.message, /is open to other users/);
  assert.equal(err.packStarted, false);
  assert.deepEqual(fs.readdirSync(s.out), [], 'nothing was written');
  assert.equal(fs.statSync(s.out).mode & 0o777, 0o755, 'the folder was not changed');
  assert.deepEqual(fs.readdirSync(path.join(s.home, 'tmp')), [], 'the private copy was removed');
});

function rewriteManifest(out, change) {
  const mp = path.join(out, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  change(m);
  fs.writeFileSync(mp, JSON.stringify(m) + NL);
}

test('pack --check needs every standard member in the manifest and exactly one records file', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out]).status, 0);
  assert.equal(evidence.checkEvidencePack(s.out).ok, true);
  const names = ['chain.json', 'summary.json', 'controls.md', 'README.txt'];
  for (const name of names) {
    const saved = fs.readFileSync(path.join(s.out, 'manifest.json'));
    rewriteManifest(s.out, (m) => { delete m.files[name]; });
    let res = evidence.checkEvidencePack(s.out);
    assert.equal(res.ok, false, name);
    assert.ok(res.problems.includes(`manifest.json does not list ${name}`), name + ': ' + res.problems.join(' | '));
    fs.writeFileSync(path.join(s.out, 'manifest.json'), saved);
    // The member itself is gone from the folder too.
    const kept = fs.readFileSync(path.join(s.out, name));
    fs.rmSync(path.join(s.out, name));
    res = evidence.checkEvidencePack(s.out);
    assert.equal(res.ok, false, name + ' removed');
    fs.writeFileSync(path.join(s.out, name), kept);
    assert.equal(evidence.checkEvidencePack(s.out).ok, true, name + ' restored');
  }
  // A manifest with only chain.json and one records file is no longer enough.
  rewriteManifest(s.out, (m) => { for (const n of names.slice(1)) delete m.files[n]; });
  assert.equal(evidence.checkEvidencePack(s.out).ok, false);
});

test('pack --check fails when the manifest lists two records files', (t) => {
  const s = setup(t);
  assert.equal(run(s.home, ['pack', '--out', s.out]).status, 0);
  const copy = fs.readFileSync(path.join(s.out, 'records.jsonl'));
  fs.writeFileSync(path.join(s.out, 'records.ocsf.jsonl'), copy);
  rewriteManifest(s.out, (m) => { m.files['records.ocsf.jsonl'] = { sha256: crypto.createHash('sha256').update(copy).digest('hex'), bytes: copy.length }; });
  const res = evidence.checkEvidencePack(s.out);
  assert.equal(res.ok, false);
  assert.ok(res.problems.includes('manifest.json lists more than one records file'), res.problems.join(' | '));
});
