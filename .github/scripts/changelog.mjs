#!/usr/bin/env node
// Changelog fragments: each pull request adds changelog.d/<name>.md instead of editing CHANGELOG.md, so sibling
// pull requests never conflict on the same lines. A release collects them into its CHANGELOG.md section.
//
//   node .github/scripts/changelog.mjs check --base <ref>     pull request check (see checkPullRequest)
//   node .github/scripts/changelog.mjs summary --base <ref>   list the fragments the pull request adds or changes
//                                                             (printed, and appended to $GITHUB_STEP_SUMMARY when set)
//   node .github/scripts/changelog.mjs warn-docs --base <ref>  a GitHub warning (exit 0) when the pull request changes only
//                                                             documentation and adds no fragment
//   node .github/scripts/changelog.mjs preview                print the section the next release would get
//   node .github/scripts/changelog.mjs assemble --version X.Y.Z --date YYYY-MM-DD
//                                                             write that section into CHANGELOG.md, delete the fragments
//   node .github/scripts/changelog.mjs amend --version X.Y.Z  merge fragments that landed after that section was written
//                                                             into it (release not tagged yet), delete the fragments
//   node .github/scripts/changelog.mjs release-check --version X.Y.Z
//                                                             exit 1 when the section is missing or changelog.d still
//                                                             has fragments: run it on the commit that gets the tag
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];
const FRAGMENT_DIR = 'changelog.d';
const FRAGMENT_RE = /^changelog\.d\/[^/]+\.md$/;
const UNRELEASED = '## [Unreleased]';

// Paths whose change needs a changelog fragment: what ships in a package, the plugin, the MCP Registry entry or the Action.
const SHIPPED = [
  /^packages\/[^/]+\/(?:bin|lib|src)\//,
  /^packages\/[^/]+\/(?:package\.json|pyproject\.toml|server\.json)$/,
  /^src\//,
  /^plugins\/zn-gate\//,
  /^\.claude-plugin\//, /^\.cursor-plugin\//, /^\.agents\/plugins\//,
  /^skill\//,
  /^action\.ya?ml$/,
  /^Cargo\.(?:toml|lock)$/,
  /^go\//,
];
const NEVER = [/(?:^|\/)README[^/]*\.md$/i, /(?:^|\/)tests?\//, /(?:^|\/)__tests__\//, /(?:^|\/)fixtures\//, /\.test\.[cm]?[jt]s$/, /_test\.go$/];

export function needsFragment(file) {
  return SHIPPED.some((re) => re.test(file)) && !NEVER.some((re) => re.test(file));
}

/* A fragment holds only `### <Section>` headings and `- ` bullets (continuation lines indented by two spaces). */
export function parseFragment(text, name = 'fragment') {
  const out = {};
  let current = null;
  const errors = [];
  for (const [i, raw] of String(text).replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n').entries()) {
    const line = raw.replace(/\s+$/, '');
    if (!line) continue;
    const h = /^### (\w+)$/.exec(line);
    if (h) {
      if (!SECTIONS.includes(h[1])) errors.push(`${name}:${i + 1}: unknown section "${h[1]}" (use ${SECTIONS.join(', ')})`);
      current = h[1];
      out[current] = out[current] || [];
    } else if (line.startsWith('- ')) {
      if (!current) errors.push(`${name}:${i + 1}: a bullet before any "### <Section>" heading`);
      else out[current].push(line);
    } else if (/^ {2}\S/.test(line) && current && out[current].length) {
      out[current][out[current].length - 1] += '\n' + line;
    } else {
      errors.push(`${name}:${i + 1}: only "### <Section>" headings and "- " bullets are allowed`);
    }
  }
  if (!errors.length && !Object.values(out).some((b) => b.length)) {
    const empty = !String(text).replace(/^﻿/, '').trim();
    errors.push(empty
      ? `${name}: the fragment is empty; add a "### <Section>" heading and at least one "- " bullet that says what changed for users`
      : `${name}: no bullets`);
  }
  return { sections: out, errors };
}

function unreleasedBounds(changelog) {
  const start = changelog.indexOf(UNRELEASED + '\n');
  if (start < 0) throw new Error('CHANGELOG.md has no "## [Unreleased]" heading');
  const bodyStart = start + UNRELEASED.length + 1;
  const next = changelog.indexOf('\n## [', bodyStart);
  return { start, bodyStart, end: next < 0 ? changelog.length : next + 1 };
}

export function unreleasedText(changelog) {
  const b = unreleasedBounds(changelog);
  return changelog.slice(b.bodyStart, b.end).trim();
}

/* Merge the bullets left under [Unreleased] with the fragments, section by section, in the order of SECTIONS. */
export function buildSection(unreleased, fragments) {
  const merged = {};
  const add = (sections) => {
    for (const [s, bullets] of Object.entries(sections)) for (const b of bullets) (merged[s] = merged[s] || []).push(b);
  };
  if (unreleased) {
    const u = parseFragment(unreleased, 'CHANGELOG.md [Unreleased]');
    if (u.errors.length && !/no bullets/.test(u.errors.join())) throw new Error(u.errors.join('\n'));
    add(u.sections);
  }
  for (const f of fragments) add(f.sections);
  return SECTIONS.filter((s) => merged[s] && merged[s].length).map((s) => `### ${s}\n${merged[s].join('\n')}\n`).join('\n');
}

export function readFragments(root) {
  const dir = path.join(root, FRAGMENT_DIR);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === 'README.md') continue;
    const rel = FRAGMENT_DIR + '/' + e.name;
    if (!e.isFile() || !FRAGMENT_RE.test(rel)) {
      out.push({ file: rel, sections: {}, errors: [`${rel}: fragments are plain .md files directly in ${FRAGMENT_DIR}/`] });
      continue;
    }
    out.push({ file: rel, ...parseFragment(fs.readFileSync(path.join(dir, e.name), 'utf8'), rel) });
  }
  return out;
}

/* The compare links at the bottom: [Unreleased] moves to the new tag, and the new version links from the previous one. */
export function updateLinks(changelog, version) {
  const re = /^\[Unreleased\]: (\S+)\/compare\/(v[^.\s]+\.[^.\s]+\.[^.\s]+?)\.\.\.(\S+)$/m;
  const m = re.exec(changelog);
  if (!m) return changelog;
  const [line, base, prev, head] = m;
  return changelog.replace(line, `[Unreleased]: ${base}/compare/v${version}...${head}\n[${version}]: ${base}/compare/${prev}...v${version}`);
}

export function assemble(root, version, date) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version || '')) throw new Error('version must look like 1.2.3');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('date must look like 2026-01-31');
  const file = path.join(root, 'CHANGELOG.md');
  const changelog = fs.readFileSync(file, 'utf8');
  if (changelog.includes(`## [${version}]`)) throw new Error(`CHANGELOG.md already has a section for ${version}`);
  const fragments = readFragments(root);
  const bad = fragments.flatMap((f) => f.errors);
  if (bad.length) throw new Error(bad.join('\n'));
  const b = unreleasedBounds(changelog);
  const section = buildSection(unreleasedText(changelog), fragments);
  if (!section) throw new Error('nothing to release: [Unreleased] and changelog.d are empty');
  const out = updateLinks(changelog.slice(0, b.bodyStart) + `\n## [${version}] - ${date}\n\n${section}\n` + changelog.slice(b.end), version);
  fs.writeFileSync(file, out);
  for (const f of fragments) fs.unlinkSync(path.join(root, f.file));
  return { fragments: fragments.length };
}

/* Body bounds of an existing "## [X.Y.Z] - date" section. */
function versionBounds(changelog, version) {
  const start = changelog.indexOf(`\n## [${version}] - `);
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const bodyStart = changelog.indexOf('\n', start + 1) + 1;
  const next = changelog.indexOf('\n## [', bodyStart);
  return { bodyStart, end: next < 0 ? changelog.length : next + 1 };
}

/* Fragments merged into the release branch after its section was assembled (assemble refuses an existing section):
 * add their bullets to that section, section by section, after the bullets already there, and delete them. Text
 * above the first "### " heading (a release introduction) is kept as it is. Only for a version not tagged yet. */
export function amend(root, version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version || '')) throw new Error('version must look like 1.2.3');
  const file = path.join(root, 'CHANGELOG.md');
  const changelog = fs.readFileSync(file, 'utf8');
  const b = versionBounds(changelog, version);
  const fragments = readFragments(root);
  const bad = fragments.flatMap((f) => f.errors);
  if (bad.length) throw new Error(bad.join('\n'));
  if (!fragments.length) throw new Error('nothing to amend: changelog.d has no fragments');
  const body = changelog.slice(b.bodyStart, b.end);
  const h = body.search(/^### /m);
  const intro = (h < 0 ? body : body.slice(0, h)).trim();
  const section = buildSection(h < 0 ? '' : body.slice(h).trim(), fragments);
  const rest = changelog.slice(b.end);
  fs.writeFileSync(file, changelog.slice(0, b.bodyStart) + '\n' + (intro ? intro + '\n\n' : '') + section + (rest ? '\n' + rest : ''));
  for (const f of fragments) fs.unlinkSync(path.join(root, f.file));
  return { fragments: fragments.length };
}

/* What the tagged commit must hold: the version's section, and no fragment left over (it would land in the next release). */
export function releaseCheck(root, version) {
  const errors = [];
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version || '')) return ['version must look like 1.2.3'];
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  if (!changelog.includes(`\n## [${version}] - `)) errors.push(`CHANGELOG.md has no "## [${version}] - <date>" section`);
  const left = readFragments(root).map((f) => f.file);
  if (left.length) {
    errors.push(`changelog.d still has ${left.length} fragment(s) that are not in the ${version} notes: ${left.join(', ')}; ` +
      `run: node .github/scripts/changelog.mjs amend --version ${version}`);
  }
  return errors;
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/* `git diff --name-status -z`: status, then one path (two for renames and copies), each NUL-terminated. */
export function parseNameStatus(z) {
  const parts = z.split('\0');
  const out = [];
  for (let i = 0; i < parts.length && parts[i]; ) {
    const status = parts[i++];
    if (/^[RC]/.test(status)) { i++; out.push({ status, file: parts[i++] }); } else out.push({ status, file: parts[i++] });
  }
  return out;
}

/* Compare [Unreleased] on the base and on the head as whole entries (section plus the full bullet, continuation lines
 * included). The head may only drop entries, and each dropped entry must reappear in full, in the same section, in a
 * fragment this pull request adds. What is left must still parse the way the assembler reads it. */
function unreleasedChangeErrors(root, before, after, fragments) {
  const norm = (l) => l.replace(/\s+/g, ' ').trim();
  const real = (r) => r.errors.filter((e) => !/no bullets|is empty/.test(e));
  const b = parseFragment(before, 'base [Unreleased]');
  const a = parseFragment(after, 'CHANGELOG.md [Unreleased]');
  const edited = 'CHANGELOG.md [Unreleased] was edited: add a file in changelog.d/ instead (see changelog.d/README.md)';
  if (real(b).length) return [edited];
  if (real(a).length) return [`CHANGELOG.md [Unreleased] is not valid after this change: ${real(a).join('; ')}`];
  const removed = [];
  for (const s of new Set([...Object.keys(a.sections), ...Object.keys(b.sections)])) {
    const old = (b.sections[s] || []).map(norm);
    let at = 0;
    for (const bullet of (a.sections[s] || []).map(norm)) {
      const i = old.indexOf(bullet, at);
      if (i < 0) return [edited];
      for (let k = at; k < i; k++) removed.push([s, (b.sections[s])[k]]);
      at = i + 1;
    }
    for (let k = at; k < old.length; k++) removed.push([s, b.sections[s][k]]);
  }
  if (!removed.length) return [];
  if (!fragments.length) {
    return ['CHANGELOG.md [Unreleased] lost entries but this pull request adds no changelog.d/ fragment: move the entry into a fragment instead of deleting it'];
  }
  const moved = new Map();
  for (const f of fragments) {
    const sec = parseFragment(fs.readFileSync(path.join(root, f), 'utf8'), f).sections;
    for (const [name, bullets] of Object.entries(sec)) for (const x of bullets) moved.set(name + '\0' + norm(x), (moved.get(name + '\0' + norm(x)) || 0) + 1);
  }
  const errors = [];
  for (const [s, bullet] of removed) {
    const key = s + '\0' + norm(bullet);
    if (moved.get(key) > 0) { moved.set(key, moved.get(key) - 1); continue; }
    errors.push(`CHANGELOG.md [Unreleased] lost an entry that is not in a changelog.d/ fragment of this pull request (section ${s}): ${norm(bullet).slice(0, 100)}. Move the whole entry, continuation lines included, into a fragment under the same section instead of deleting it`);
  }
  return errors;
}

/* Pull request rules: a valid fragment when shipped files change, and no edits to [Unreleased] in CHANGELOG.md
 * (which is what made sibling pull requests conflict). Release work (release, back-merge and plugin-pin branches,
 * and pull requests into a release branch) may edit CHANGELOG.md and needs no fragment. */
export function checkPullRequest(root, base, { skip = false, release = false } = {}) {
  const changed = parseNameStatus(git(root, ['diff', '--name-status', '-z', `${base}...HEAD`]));
  const errors = [];
  const touched = changed.filter((c) => c.file.startsWith(FRAGMENT_DIR + '/') && c.file !== FRAGMENT_DIR + '/README.md' && c.status !== 'D');
  const fragments = [];
  for (const f of touched) {
    if (!FRAGMENT_RE.test(f.file)) { errors.push(`${f.file}: fragments are plain .md files directly in ${FRAGMENT_DIR}/`); continue; }
    fragments.push(f.file);
    errors.push(...parseFragment(fs.readFileSync(path.join(root, f.file), 'utf8'), f.file).errors);
  }
  if (!release && changed.some((c) => c.file === 'CHANGELOG.md')) {
    let before = '';
    try { before = unreleasedText(git(root, ['show', `${base}:CHANGELOG.md`])); } catch (_) { /* no file on the base */ }
    const after = unreleasedText(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'));
    if (before !== after) errors.push(...unreleasedChangeErrors(root, before, after, fragments));
  }
  const code = changed.filter((c) => needsFragment(c.file)).map((c) => c.file);
  if (code.length && !fragments.length && !skip && !release) {
    errors.push(`this pull request changes shipped files (${code.slice(0, 3).join(', ')}${code.length > 3 ? ', ...' : ''}) but adds no changelog.d/ fragment; add one, or the "no-changelog" label if users see no change`);
  }
  return { errors, code, fragments };
}

// Documentation: docs/ and Markdown files. A pull request that changes only these needs no fragment.
const DOCS_ONLY_RE = /^docs\/|\.md$/i;

/* A pull request that changes only documentation (docs/ and Markdown files) and adds no fragment gets a warning, not a
 * failure: a docs fix often needs no changelog entry, but a user who reads the release notes should not miss a change
 * that has one. Release work and pull requests labelled no-changelog get none. Returns the warning text, or null. */
export function docsFragmentWarning(root, base, { skip = false, release = false } = {}) {
  if (skip || release) return null;
  const changed = parseNameStatus(git(root, ['diff', '--name-status', '-z', `${base}...HEAD`]));
  if (!changed.length || !changed.every((c) => DOCS_ONLY_RE.test(c.file))) return null;
  const fragment = changed.some((c) => c.status !== 'D' && c.file.startsWith(FRAGMENT_DIR + '/') && c.file !== FRAGMENT_DIR + '/README.md');
  if (fragment) return null;
  return 'this pull request changes only documentation and adds no changelog.d/ fragment. Add one if users should read about it, or ignore this warning.';
}

/* How to fix a failed check, shown in the job log and in the job summary. It is plain text built from constants:
 * nothing from the pull request (title, branch name, file names) goes into it. */
export function fragmentHint() {
  return [
    `Add a file in ${FRAGMENT_DIR}/ named after your branch, for example ${FRAGMENT_DIR}/fix-init-guard.md:`,
    '',
    '```markdown',
    '### Fixed',
    '- `zn-gate check` gives a repair that works after a Node.js version is removed.',
    '```',
    '',
    'Sections: Added, Changed, Deprecated, Removed, Fixed, Security. Use only "### <Section>" headings and "- " bullets.',
    'If users see no change, ask a maintainer to add the "no-changelog" label instead.',
    `More: ${FRAGMENT_DIR}/README.md. To check locally: node .github/scripts/changelog.mjs check --base <your base branch>`,
  ].join('\n');
}

/* The job summary of a pull request: one line per fragment it adds or changes, with the sections it holds.
 * File names come from the pull request, so they go into code spans with backticks and line breaks replaced. */
export function summaryMarkdown(root, base) {
  const heading = '### Changelog fragments in this pull request';
  const changed = parseNameStatus(git(root, ['diff', '--name-status', '-z', `${base}...HEAD`]));
  const rows = [];
  for (const c of changed) {
    if (c.status === 'D' || !c.file.startsWith(FRAGMENT_DIR + '/') || c.file === FRAGMENT_DIR + '/README.md') continue;
    const shown = '`' + c.file.replace(/[`\r\n\t]/g, '?') + '`';
    const how = c.status === 'A' ? 'added' : 'changed';
    let sections = 'not a valid fragment';
    if (FRAGMENT_RE.test(c.file)) {
      const found = parseFragment(fs.readFileSync(path.join(root, c.file), 'utf8'), c.file).sections;
      sections = SECTIONS.filter((s) => found[s] && found[s].length).join(', ') || 'no sections';
    }
    rows.push(`- ${shown}: ${how}, sections: ${sections}`);
  }
  if (!rows.length) return `${heading}\n\nNo changelog fragment is added or changed.\n`;
  return `${heading}\n\n${rows.join('\n')}\n`;
}

function main(argv) {
  const root = process.cwd();
  const [cmd, ...rest] = argv;
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  if (cmd === 'check') {
    const base = opt('--base');
    if (!base) throw new Error('check needs --base <ref>');
    const r = checkPullRequest(root, base, { skip: process.env.CHANGELOG_SKIP === '1', release: process.env.CHANGELOG_RELEASE === '1' });
    if (r.errors.length) {
      for (const e of r.errors) console.error('changelog: ' + e);
      console.error('\n' + fragmentHint());
      // The summary needs no token and no write permission: it is a file of the job itself.
      if (process.env.GITHUB_STEP_SUMMARY) {
        const list = r.errors.map((e) => '- ' + e).join('\n');
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Changelog check failed\n\n${list}\n\n${fragmentHint()}\n`);
      }
      return 1;
    }
    console.log(`changelog OK: ${r.fragments.length} fragment(s), ${r.code.length} shipped file(s) changed`);
    return 0;
  }
  if (cmd === 'warn-docs') {
    const base = opt('--base');
    if (!base) throw new Error('warn-docs needs --base <ref>');
    const warning = docsFragmentWarning(root, base, { skip: process.env.CHANGELOG_SKIP === '1', release: process.env.CHANGELOG_RELEASE === '1' });
    // A workflow command: the text is constant, so nothing from the pull request reaches the annotation.
    if (warning) console.log(`::warning title=Changelog fragment::${warning}`);
    else console.log('changelog docs check OK: no warning');
    return 0;
  }
  if (cmd === 'summary') {
    const base = opt('--base');
    if (!base) throw new Error('summary needs --base <ref>');
    const md = summaryMarkdown(root, base);
    process.stdout.write(md);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
    return 0;
  }
  if (cmd === 'preview') {
    const fragments = readFragments(root);
    const bad = fragments.flatMap((f) => f.errors);
    if (bad.length) { console.error(bad.join('\n')); return 1; }
    process.stdout.write(buildSection(unreleasedText(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')), fragments) || '(nothing yet)\n');
    return 0;
  }
  if (cmd === 'assemble') {
    const r = assemble(root, opt('--version'), opt('--date'));
    console.log(`CHANGELOG.md: wrote ${opt('--version')} from ${r.fragments} fragment(s) and [Unreleased]; add the release introduction by hand`);
    return 0;
  }
  if (cmd === 'amend') {
    const r = amend(root, opt('--version'));
    console.log(`CHANGELOG.md: added ${r.fragments} fragment(s) to ${opt('--version')}`);
    return 0;
  }
  if (cmd === 'release-check') {
    const errors = releaseCheck(root, opt('--version'));
    if (errors.length) { console.error(errors.join('\n')); return 1; }
    console.log(`CHANGELOG.md has ${opt('--version')} and changelog.d has no fragments left`);
    return 0;
  }
  console.error('usage: changelog.mjs check --base <ref> | summary --base <ref> | warn-docs --base <ref> | preview | assemble --version X.Y.Z --date YYYY-MM-DD | amend --version X.Y.Z | release-check --version X.Y.Z');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error('changelog: ' + e.message); process.exitCode = 1; }
}
