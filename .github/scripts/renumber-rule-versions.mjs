// Gives the rule layers a branch changed a version that is free, after the base branch moved on.
//
//   node .github/scripts/renumber-rule-versions.mjs <base-ref> [--also <ref>]... [--write]
//
// For every layer whose files changed since the merge base, the new version is the one after the newest of:
// the base branch as it is now, and each --also ref (another open branch that will merge first). A version
// that is already newer than all of them stays. Constants that must agree in Node and Python get one value.
// Without --write it only prints the plan. With --write it edits the constants and removes the snapshot entry
// the branch had added under the old version; the snapshot itself is written by update-rules-snapshot.js.
// Tests: node --test .github/scripts/renumber-rule-versions.test.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SPECS, PARITY, VERSION_FORMAT, compareVersions, extractVersion } from './check-rule-versions.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { LAYERS } = createRequire(import.meta.url)(path.join(REPO, 'packages', 'zn-gate', 'test', 'helpers', 'rules_snapshot.js'));
const SNAPSHOTS = 'packages/zn-gate/test/fixtures/rules_snapshot';

// The version after the newest one in `taken`: today's first, or the next number when that date is today or later.
export function nextVersion(taken, today) {
  const top = taken.filter((v) => VERSION_FORMAT.test(v ?? '')).sort(compareVersions).at(-1);
  if (!top) return `${today}.1`;
  const [date, n] = top.split('.');
  return date >= today ? `${date}.${Number(n) + 1}` : `${today}.1`;
}

// head, base: spec id -> version. others: a list of such maps (the base tip and the --also refs).
// Returns [{ id, from, to }] for the constants that must change.
export function planRenumber({ specs = SPECS, parity = PARITY, head, base, others, changedFiles, today }) {
  const changed = new Set(changedFiles);
  const groups = [];
  for (const spec of specs) {
    const pair = parity.find((p) => p.includes(spec.id));
    const ids = pair ? pair.filter((id) => specs.some((s) => s.id === id)) : [spec.id];
    if (!groups.some((g) => g.includes(spec.id))) groups.push(ids);
  }
  const plan = [];
  for (const ids of groups) {
    const mine = specs.filter((s) => ids.includes(s.id));
    if (!mine.some((s) => s.files.some((f) => changed.has(f)))) continue;
    const taken = ids.flatMap((id) => [base[id], ...others.map((o) => o[id])]).filter((v) => VERSION_FORMAT.test(v ?? ''));
    const values = ids.map((id) => head[id]);
    const agree = values.every((v) => v === values[0] && VERSION_FORMAT.test(v ?? ''));
    if (agree && taken.every((v) => compareVersions(values[0], v) > 0)) continue;
    // Values that disagree must both move past each other too, so the new one is newer than either.
    const to = nextVersion(agree ? taken : [...taken, ...values], today);
    ids.forEach((id, i) => { if (values[i] !== to) plan.push({ id, from: values[i], to }); });
  }
  return plan;
}

// Replaces the version in the assignment and in a "NAME: <version>" comment; line endings are kept.
export function rewriteVersion(text, spec, from, to) {
  if (extractVersion(text, spec) !== from) throw new Error(`${spec.versionFile}: ${spec.constName} is not ${from}`);
  const v = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = text.replace(new RegExp(`((?<![A-Za-z0-9_])${spec.constName}(?:\\s*=\\s*['"]|:\\s*))${v}(?![0-9])`, 'g'), (_, lead) => lead + to);
  if (extractVersion(out, spec) !== to) throw new Error(`${spec.versionFile}: ${spec.constName} was not rewritten`);
  return out;
}

export function main(argv, { root = REPO, today = new Date().toISOString().slice(0, 10), log = console.log, error = console.error } = {}) {
  const args = argv.slice(2);
  const also = [];
  let write = false;
  let baseRef = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--write') write = true;
    else if (args[i] === '--also' && args[i + 1]) also.push(args[++i]);
    else if (!args[i].startsWith('-') && !baseRef) baseRef = args[i];
    else { baseRef = null; break; }
  }
  if (!baseRef) {
    error('usage: node .github/scripts/renumber-rule-versions.mjs <base-ref> [--also <ref>]... [--write]');
    return 2;
  }
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const show = (rev, file) => { try { return git('show', `${rev}:${file}`); } catch { return null; } };
  const versionsAt = (rev) => Object.fromEntries(SPECS.map((s) => [s.id, extractVersion(show(rev, s.versionFile), s)]));
  let mergeBase;
  try {
    for (const ref of [baseRef, ...also]) git('rev-parse', '--verify', '-q', `${ref}^{commit}`);
    mergeBase = git('merge-base', baseRef, 'HEAD').trim();
  } catch (e) {
    error(`cannot read ${[baseRef, ...also].join(', ')} (is every ref fetched?): ${String(e.stderr || e.message).trim()}`);
    return 2;
  }
  const read = (s) => readFileSync(path.join(root, s.versionFile), 'utf8');
  const plan = planRenumber({
    head: Object.fromEntries(SPECS.map((s) => [s.id, extractVersion(read(s), s)])),
    base: versionsAt(mergeBase),
    others: [baseRef, ...also].map(versionsAt),
    changedFiles: git('diff', '--name-only', '--no-renames', mergeBase).split('\n').filter(Boolean),
    today,
  });
  if (!plan.length) { log('Rule versions are free already, nothing to renumber'); return 0; }
  for (const p of plan) {
    const spec = SPECS.find((s) => s.id === p.id);
    log(`${p.id}: ${p.from} -> ${p.to}`);
    if (!write) continue;
    writeFileSync(path.join(root, spec.versionFile), rewriteVersion(read(spec), spec, p.from, p.to));
    const layer = spec.lang === 'node' && Object.keys(LAYERS).find((n) => LAYERS[n].versionConst === spec.constName);
    const entry = layer && `${SNAPSHOTS}/${layer}/${p.from}.json`;
    // An entry that the base branch or another branch also has is theirs: it stays.
    if (entry && existsSync(path.join(root, entry)) && [baseRef, mergeBase, ...also].every((r) => show(r, entry) === null)) {
      rmSync(path.join(root, entry));
      log(`  removed ${entry}`);
    }
  }
  log(write ? 'Now run: node packages/zn-gate/scripts/update-rules-snapshot.js' : 'Nothing written (add --write)');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv);
}
