'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const ev = require('../lib/evidence');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const EVIDENCE_JS = path.join(__dirname, '..', 'lib', 'evidence.js');

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-arch-'));
  return { dir, file: path.join(dir, 'evidence.jsonl'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function write(file, label, n) {
  for (let i = 0; i < n; i++) {
    const rec = ev.logEvidence({ agent: 'test-agent', tool_name: 'bash', payload: `${label}-${i}`, verdict: 'allow' }, file, { noStats: true });
    assert.ok(rec, 'record written');
  }
}

function cli(home, args) {
  return spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
}

const archiveFiles = (file) => fs.readdirSync(path.join(path.dirname(file), 'evidence-archive'));

test('archive, keep writing, verify and verify --all pass; the manifest describes the segment', () => {
  const t = tmp();
  try {
    write(t.file, 'a', 5);
    const tipBefore = ev.getLastHash(t.file);
    const res = ev.archiveEvidence(t.file);
    assert.equal(res.archived, true);
    assert.equal(res.count, 5);
    assert.equal(res.tip_hash, tipBefore);

    const names = archiveFiles(t.file);
    assert.equal(names.length, 2);
    const manifest = JSON.parse(fs.readFileSync(res.manifest, 'utf8'));
    assert.equal(manifest.format_version, 1);
    assert.equal(manifest.count, 5);
    assert.equal(manifest.tip_hash, tipBefore);
    assert.equal(manifest.first_prev_hash, ev.GENESIS_HASH);
    assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
    assert.ok(manifest.first_timestamp && manifest.last_timestamp);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(res.file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(res.file)).mode & 0o777, 0o700);
      assert.equal(fs.statSync(res.manifest).mode & 0o777, 0o600);
    }

    // The new log starts with segment-open chained to the archived tip.
    const first = JSON.parse(fs.readFileSync(t.file, 'utf8').split('\n')[0]);
    assert.equal(first.phase, 'segment-open');
    assert.equal(first.prev_hash, tipBefore);

    write(t.file, 'b', 4);
    const v = ev.verifyEvidenceLedger(t.file);
    assert.equal(v.valid, true, v.error);
    assert.equal(v.total, 5); // segment-open + 4
    const all = ev.verifyEvidenceAll(t.file);
    assert.equal(all.valid, true, all.error);
    assert.equal(all.total, 10);
    assert.equal(all.segments, 1);

    // A second archive links to the first one.
    const res2 = ev.archiveEvidence(t.file);
    write(t.file, 'c', 2);
    assert.equal(res2.count, 5);
    const all2 = ev.verifyEvidenceAll(t.file);
    assert.equal(all2.valid, true, all2.error);
    assert.equal(all2.segments, 2);
    assert.equal(all2.total, 13);
  } finally { t.done(); }
});

test('nothing to archive for a missing or empty log', () => {
  const t = tmp();
  try {
    assert.equal(ev.archiveEvidence(t.file).archived, false);
    fs.writeFileSync(t.file, '');
    assert.equal(ev.archiveEvidence(t.file).archived, false);
    assert.equal(fs.existsSync(path.join(t.dir, 'evidence-archive', 'x')), false);
  } finally { t.done(); }
});

test('a tampered archived file makes verify --all fail, and so does a removed one', () => {
  const t = tmp();
  try {
    write(t.file, 'a', 4);
    const res = ev.archiveEvidence(t.file);
    write(t.file, 'b', 2);
    const original = fs.readFileSync(res.file, 'utf8');

    fs.writeFileSync(res.file, original.replace('"verdict":"allow"', '"verdict":"block"'));
    const bad = ev.verifyEvidenceAll(t.file);
    assert.equal(bad.valid, false);
    assert.match(bad.error, /modified|SHA-256/);
    // The live segment alone still verifies: only --all looks at the archive.
    assert.equal(ev.verifyEvidenceLedger(t.file).valid, true);

    fs.writeFileSync(res.file, original);
    assert.equal(ev.verifyEvidenceAll(t.file).valid, true);
    fs.unlinkSync(res.file);
    const gone = ev.verifyEvidenceAll(t.file);
    assert.equal(gone.valid, false);
    assert.match(gone.error, /missing/);
  } finally { t.done(); }
});

test('a missing or wrong manifest fails closed with a clear message', () => {
  const t = tmp();
  try {
    write(t.file, 'a', 3);
    const res = ev.archiveEvidence(t.file);
    write(t.file, 'b', 2);

    const saved = fs.readFileSync(res.manifest, 'utf8');
    fs.unlinkSync(res.manifest);
    const v = ev.verifyEvidenceLedger(t.file);
    assert.equal(v.valid, false);
    assert.equal(v.broken_index, 0);
    assert.match(v.error, /no archive manifest with that tip hash/);
    assert.equal(ev.verifyEvidenceAll(t.file).valid, false);

    // A manifest whose tip_hash is another value does not match.
    const wrong = JSON.parse(saved);
    wrong.tip_hash = 'f'.repeat(64);
    fs.writeFileSync(res.manifest, JSON.stringify(wrong));
    const v2 = ev.verifyEvidenceLedger(t.file);
    assert.equal(v2.valid, false);
    assert.match(v2.error, /no archive manifest/);

    fs.writeFileSync(res.manifest, saved);
    assert.equal(ev.verifyEvidenceLedger(t.file).valid, true);
  } finally { t.done(); }
});

test('a log that was never archived still verifies, and a forged segment-open without a manifest does not', () => {
  const t = tmp();
  try {
    write(t.file, 'a', 3);
    assert.equal(ev.verifyEvidenceLedger(t.file).valid, true);
    assert.equal(ev.verifyEvidenceAll(t.file).valid, true);
    const rec = ev.buildRecord({ agent: 'x', phase: 'segment-open', payload: 'x' }, 'a'.repeat(64), true);
    const lone = path.join(t.dir, 'lone.jsonl');
    fs.writeFileSync(lone, JSON.stringify(rec) + '\n');
    const v = ev.verifyEvidenceLedger(lone);
    assert.equal(v.valid, false);
    assert.match(v.error, /no archive manifest/);
  } finally { t.done(); }
});

test('a log that does not verify is not archived and nothing is changed', () => {
  const t = tmp();
  try {
    write(t.file, 'a', 3);
    const bytes = fs.readFileSync(t.file, 'utf8').replace('"verdict":"allow"', '"verdict":"block"');
    fs.writeFileSync(t.file, bytes);
    assert.throws(() => ev.archiveEvidence(t.file), /does not verify/);
    assert.equal(fs.readFileSync(t.file, 'utf8'), bytes);
    assert.equal(fs.existsSync(path.join(t.dir, 'evidence-archive')), false);
  } finally { t.done(); }
});

test('writers running while the log is archived lose and duplicate nothing', async () => {
  const t = tmp();
  const PER = 120;
  const WRITER = `
const { logEvidence } = require(process.argv[1]);
const [file, id, n] = [process.argv[2], process.argv[3], Number(process.argv[4])];
for (let i = 0; i < n; i++) {
  const rec = logEvidence({ agent: 'test-agent', tool_name: 'bash', payload: 'w' + id + '-' + i, verdict: 'allow' }, file, { noStats: true, lockWaitMs: 20000 });
  if (!rec) process.exit(3);
}
`;
  const run = (id) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', WRITER, EVIDENCE_JS, t.file, id, String(PER)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, err }));
  });
  try {
    write(t.file, 'seed', 3);
    const writers = Promise.all([run('a'), run('b'), run('c')]);
    let archived = 0;
    const start = Date.now();
    while (archived < 3 && Date.now() - start < 8000) {
      await new Promise((r) => setTimeout(r, 40));
      if (ev.archiveEvidence(t.file).archived) archived++;
    }
    const results = await writers;
    for (const r of results) assert.equal(r.code, 0, r.err);
    assert.ok(archived >= 1, 'at least one archive ran while writers were active');

    const all = ev.verifyEvidenceAll(t.file);
    assert.equal(all.valid, true, all.error);
    const full = require('../lib/evidence_archive').buildFullLog(t.file);
    try {
      const lines = fs.readFileSync(full.path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const opens = lines.filter((r) => r.phase === 'segment-open').length;
      assert.equal(opens, archived);
      const previews = lines.filter((r) => r.phase !== 'segment-open').map((r) => r.payload_preview);
      assert.equal(previews.length, 3 + 3 * PER);
      assert.equal(new Set(previews).size, previews.length, 'no record is duplicated');
      for (const id of ['a', 'b', 'c']) {
        let last = -1;
        for (let i = 0; i < PER; i++) {
          const at = previews.indexOf(`w${id}-${i}`);
          assert.ok(at > last, `w${id}-${i} is present and in order`);
          last = at;
        }
      }
    } finally { full.cleanup(); }
  } finally { t.done(); }
});

test('CLI: archive, verify, verify --all, export and pack with --include-archive', () => {
  const t = tmp();
  try {
    const log = path.join(t.dir, 'evidence.jsonl');
    write(log, 'a', 4);
    const arch = cli(t.dir, ['evidence', 'archive']);
    assert.equal(arch.status, 0, arch.stderr);
    assert.match(arch.stdout, /Archived 4 records/);
    write(log, 'b', 3);

    const v = cli(t.dir, ['evidence', '--verify']);
    assert.equal(v.status, 0, v.stdout + v.stderr);
    const vAll = cli(t.dir, ['evidence', '--verify', '--all']);
    assert.equal(vAll.status, 0, vAll.stdout + vAll.stderr);
    assert.match(vAll.stdout, /Total Records : 8/);
    assert.match(vAll.stdout, /Segments      : 1 archived/);

    // Live only: 1 segment-open + 3.
    const live = cli(t.dir, ['evidence', '--export']);
    assert.equal(live.status, 0, live.stderr);
    assert.equal(live.stdout.split('\n').filter(Boolean).length, 4);
    const incl = cli(t.dir, ['evidence', '--export', '--include-archive']);
    assert.equal(incl.status, 0, incl.stderr);
    assert.equal(incl.stdout.split('\n').filter(Boolean).length, 8);

    const outDir = path.join(t.dir, 'pack-all');
    const pack = cli(t.dir, ['evidence', 'pack', '--out', outDir, '--include-archive']);
    assert.equal(pack.status, 0, pack.stdout + pack.stderr);
    assert.match(pack.stdout, /8 records in the period/);
    assert.match(pack.stdout, /chain VERIFIED/);
    const outLive = path.join(t.dir, 'pack-live');
    const packLive = cli(t.dir, ['evidence', 'pack', '--out', outLive]);
    assert.equal(packLive.status, 0, packLive.stdout + packLive.stderr);
    assert.match(packLive.stdout, /4 records in the period/);

    // Tamper with the archive: --verify --all and the archive-including export fail.
    const segName = fs.readdirSync(path.join(t.dir, 'evidence-archive')).find((n) => n.endsWith('.jsonl'));
    const segPath = path.join(t.dir, 'evidence-archive', segName);
    fs.writeFileSync(segPath, fs.readFileSync(segPath, 'utf8').replace('"verdict":"allow"', '"verdict":"block"'));
    assert.equal(cli(t.dir, ['evidence', '--verify', '--all']).status, 1);
    assert.equal(cli(t.dir, ['evidence', '--export', '--include-archive']).status, 1);
    assert.equal(cli(t.dir, ['evidence', '--verify']).status, 0);
  } finally { t.done(); }
});

test('the size and age notice', () => {
  const t = tmp();
  try {
    write(t.file, 'a', 3);
    assert.equal(ev.archiveNotice(t.file), null);
    const big = ev.archiveNotice(t.file, { maxBytes: 10 });
    assert.match(big, /zn-gate evidence archive/);
    const old = ev.archiveNotice(t.file, { now: new Date(Date.now() + 91 * 86400000) });
    assert.match(old, /91 days old/);
    assert.equal(ev.archiveNotice(t.file, { now: new Date(Date.now() + 89 * 86400000) }), null);
    assert.equal(ev.archiveNotice(path.join(t.dir, 'missing.jsonl')), null);
    const out = cli(t.dir, ['evidence']);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /Notice:/);
  } finally { t.done(); }
});
