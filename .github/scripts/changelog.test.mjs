import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFragment, parseNameStatus, buildSection, assemble, amend, releaseCheck, checkPullRequest, needsFragment, fragmentHint, summaryMarkdown, docsFragmentWarning } from './changelog.mjs';

const CLI = fileURLToPath(new URL('./changelog.mjs', import.meta.url));

// Runs the command line in a folder; the CI variables are cleared unless a test sets them.
function cli(dir, args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CHANGELOG_SKIP: '0', CHANGELOG_RELEASE: '0', GITHUB_STEP_SUMMARY: '', ...env },
  });
}

const CHANGELOG = `# Changelog

## [Unreleased]

### Fixed
- An old fix still under Unreleased.

## [1.0.0] - 2026-01-01

### Added
- First release.
`;

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-changelog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'next'); g('config', 'user.email', 't@example.com'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
  fs.mkdirSync(path.join(dir, 'packages', 'zn-gate', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'packages', 'zn-gate', 'lib', 'a.js'), '1\n');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  g('checkout', '-q', '-b', 'feature');
  return { dir, g };
}

test('a fragment holds only section headings and bullets', () => {
  const ok = parseFragment('### Fixed\n- One.\n  continued.\n\n### Added\n- Two.\n');
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.sections.Fixed, ['- One.\n  continued.']);
  assert.match(parseFragment('### Fixes\n- x\n').errors[0], /unknown section "Fixes"/);
  assert.match(parseFragment('- x\n').errors[0], /before any/);
  assert.match(parseFragment('### Added\nplain text\n').errors[0], /only/);
  assert.match(parseFragment('### Added\n').errors[0], /no bullets/);
});

test('an empty or whitespace-only fragment fails with a message that says it is empty', () => {
  for (const body of ['', '\n', '  \n\t\n', '﻿\n']) {
    const errors = parseFragment(body, 'changelog.d/x.md').errors;
    assert.equal(errors.length, 1, JSON.stringify(body));
    assert.match(errors[0], /^changelog\.d\/x\.md: the fragment is empty; add a "### <Section>" heading and at least one "- " bullet/);
  }
});

test('a pull request that adds an empty fragment fails the check', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'empty.md'), '  \n\n');
  g('add', '-A'); g('commit', '-qm', 'empty fragment');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /changelog\.d\/empty\.md: the fragment is empty/);
});

test('the release section merges [Unreleased] and the fragments in a fixed section order', () => {
  const s = buildSection('### Fixed\n- Old fix.', [parseFragment('### Fixed\n- New fix.\n### Added\n- New thing.\n')]);
  assert.equal(s, '### Added\n- New thing.\n\n### Fixed\n- Old fix.\n- New fix.\n');
});

test('assemble writes the version, empties [Unreleased] and deletes the fragments', (t) => {
  const { dir } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'README.md'), 'how to\n');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'feat-x.md'), '### Added\n- Feature X.\n');
  assemble(dir, '1.1.0', '2026-02-01');
  const out = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  assert.match(out, /## \[Unreleased\]\n\n## \[1\.1\.0\] - 2026-02-01\n\n### Added\n- Feature X\.\n\n### Fixed\n- An old fix still under Unreleased\.\n\n## \[1\.0\.0\]/);
  assert.equal(fs.existsSync(path.join(dir, 'changelog.d', 'feat-x.md')), false);
  assert.equal(fs.existsSync(path.join(dir, 'changelog.d', 'README.md')), true);
  assert.throws(() => assemble(dir, '1.1.0', '2026-02-01'), /already has a section/);
});

test('a pull request that changes shipped code needs a fragment; docs and tests do not', (t) => {
  const { dir, g } = repo(t);
  fs.writeFileSync(path.join(dir, 'packages', 'zn-gate', 'lib', 'a.js'), '2\n');
  g('commit', '-qam', 'code');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /adds no changelog\.d\/ fragment/);
  assert.deepEqual(checkPullRequest(dir, 'next', { skip: true }).errors, []);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'feature.md'), '### Fixed\n- A fix.\n');
  g('add', '-A'); g('commit', '-qm', 'fragment');
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
  assert.equal(needsFragment('docs/check.md'), false);
  assert.equal(needsFragment('packages/zn-gate/test/a.test.js'), false);
  assert.equal(needsFragment('packages/zn-gate/README.md'), false);
  assert.equal(needsFragment('packages/zn-gate-py/src/zn_gate/cli.py'), true);
});

test('editing [Unreleased] directly is refused, except on a release branch; a bad fragment fails', (t) => {
  const { dir, g } = repo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG.replace('- An old fix still under Unreleased.', '- An old fix still under Unreleased.\n- Added by hand.'));
  g('commit', '-qam', 'edit');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /\[Unreleased\] was edited/);
  assert.deepEqual(checkPullRequest(dir, 'next', { release: true }).errors, []);
  g('checkout', '-q', 'next'); g('checkout', '-q', '-b', 'bad');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'bad.md'), 'just text\n');
  g('add', '-A'); g('commit', '-qm', 'bad');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /only "### <Section>" headings/);
});

function removeStray(dir, g) {
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG.replace('- An old fix still under Unreleased.\n', ''));
}

test('removing a stray [Unreleased] entry is allowed when the pull request adds a fragment', (t) => {
  const { dir, g } = repo(t);
  removeStray(dir, g);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'moved.md'), '### Fixed\n- An old fix still under Unreleased.\n');
  g('add', '-A'); g('commit', '-qm', 'move');
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
});

test('removing an [Unreleased] entry while adding an unrelated fragment fails', (t) => {
  const { dir, g } = repo(t);
  removeStray(dir, g);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'other.md'), '### Fixed\n- Something else entirely.\n');
  g('add', '-A'); g('commit', '-qm', 'erase');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /lost an entry that is not in a changelog\.d\/ fragment/);
  g('checkout', '-q', 'next'); g('checkout', '-q', '-b', 'wrongsection');
  removeStray(dir, g);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'moved.md'), '### Added\n- An old fix still under Unreleased.\n');
  g('add', '-A'); g('commit', '-qm', 'wrong section');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /lost an entry/);
});

test('a removed entry matches its fragment despite line endings and spacing', (t) => {
  const { dir, g } = repo(t);
  removeStray(dir, g);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'moved.md'), '### Fixed\r\n-  An old fix   still under Unreleased.  \r\n');
  g('add', '-A'); g('commit', '-qm', 'crlf move');
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
});

test('removing an [Unreleased] entry without adding a fragment fails', (t) => {
  const { dir, g } = repo(t);
  removeStray(dir, g);
  g('commit', '-qam', 'drop');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /adds no changelog\.d\/ fragment/);
});

test('adding or rewriting an [Unreleased] line fails even with a fragment', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'x.md'), '### Fixed\n- Something.\n');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG.replace('under Unreleased.', 'under Unreleased.\n- Added by hand.'));
  g('add', '-A'); g('commit', '-qm', 'add');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /\[Unreleased\] was edited/);
  g('checkout', '-q', 'next'); g('checkout', '-q', '-b', 'rewrite');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'x.md'), '### Fixed\n- Something.\n');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG.replace('An old fix', 'A reworded fix'));
  g('add', '-A'); g('commit', '-qm', 'rewrite');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /\[Unreleased\] was edited/);
});

const MULTI = `# Changelog

## [Unreleased]

### Changed
- Keeps the first line.
  And the continuation line.

### Fixed
- An old fix still under Unreleased.

## [1.0.0] - 2026-01-01
`;

function multiRepo(t) {
  const r = repo(t);
  fs.writeFileSync(path.join(r.dir, 'CHANGELOG.md'), MULTI);
  r.g('commit', '-qam', 'multi');
  r.g('checkout', '-q', 'feature'); r.g('checkout', '-q', '-B', 'next'); r.g('checkout', '-q', '-b', 'work');
  return r;
}

test('moving a multiline entry into a fragment passes; a fragment with only its first line fails', (t) => {
  const { dir, g } = multiRepo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), MULTI.replace('- Keeps the first line.\n  And the continuation line.\n', ''));
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'm.md'), '### Changed\r\n- Keeps the first line.\r\n  And the   continuation line.\r\n');
  g('add', '-A'); g('commit', '-qm', 'move');
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
  fs.writeFileSync(path.join(dir, 'changelog.d', 'm.md'), '### Changed\n- Keeps the first line.\n');
  g('add', '-A'); g('commit', '-qm', 'truncate');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /lost an entry/);
});

test('removing only the continuation line of an entry fails even with a fragment', (t) => {
  const { dir, g } = multiRepo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), MULTI.replace('\n  And the continuation line.', ''));
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'x.md'), '### Fixed\n- Something unrelated.\n');
  g('add', '-A'); g('commit', '-qm', 'drop continuation');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /was edited|lost an entry/);
});

test('removing a heading but keeping its bullet fails', (t) => {
  const { dir, g } = multiRepo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), MULTI.replace('### Fixed\n', ''));
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'x.md'), '### Fixed\n- Something unrelated.\n');
  g('add', '-A'); g('commit', '-qm', 'drop heading');
  assert.notDeepEqual(checkPullRequest(dir, 'next').errors, []);
  g('checkout', '-q', 'next'); g('checkout', '-q', '-b', 'orphan');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), MULTI.replace('### Changed\n', ''));
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'x.md'), '### Fixed\n- Something unrelated.\n');
  g('add', '-A'); g('commit', '-qm', 'orphan bullet');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /not valid after this change|was edited/);
});

test('assemble moves the compare links to the new version', (t) => {
  const { dir } = repo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG + '\n[Unreleased]: https://github.com/example/repo/compare/v1.0.0...next\n[1.0.0]: https://github.com/example/repo/releases/tag/v1.0.0\n');
  assemble(dir, '1.1.0', '2026-02-01');
  const out = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  assert.match(out, /\[Unreleased\]: https:\/\/github\.com\/example\/repo\/compare\/v1\.1\.0\.\.\.next\n\[1\.1\.0\]: https:\/\/github\.com\/example\/repo\/compare\/v1\.0\.0\.\.\.v1\.1\.0\n\[1\.0\.0\]/);
});

test('shipped files: plugin skills and manifests count; repo tools, tests and fixtures do not', () => {
  for (const f of ['plugins/zn-gate/skills/zn-secrets/SKILL.md', '.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json',
    'packages/zn-gate/server.json', 'skill/SKILL.md', 'Cargo.lock', 'go/client.go', 'go/go.mod']) assert.equal(needsFragment(f), true, f);
  for (const f of ['plugins/tools/check-plugins.js', 'plugins/zn-gate/README.md', 'packages/zn-gate/lib/x.test.js',
    'packages/zn-gate/test/fixtures/a.json', 'plugins/zn-gate/tests/a.js', 'go/README.md', 'go/client_test.go']) assert.equal(needsFragment(f), false, f);
});

test('a fragment with a byte order mark, a non-ASCII name, or in a subfolder', (t) => {
  assert.deepEqual(parseFragment('﻿### Fixed\n- x\n').errors, []);
  const { dir, g } = repo(t);
  fs.writeFileSync(path.join(dir, 'packages', 'zn-gate', 'lib', 'a.js'), '2\n');
  fs.mkdirSync(path.join(dir, 'changelog.d', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'changelog.d', 'café fix.md'), '### Fixed\n- A fix.\n');
  g('add', '-A'); g('commit', '-qm', 'accent');
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
  fs.writeFileSync(path.join(dir, 'changelog.d', 'sub', 'x.md'), '### Fixed\n- Lost.\n');
  g('add', '-A'); g('commit', '-qm', 'sub');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /directly in changelog\.d/);
});

test('the job summary lists the fragments a pull request adds, and skips the README', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'fix-a.md'), '### Fixed\n- A fix.\n### Added\n- Something new.\n');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'README.md'), '# Fragments\n');
  g('add', '-A'); g('commit', '-qm', 'fragments');
  assert.equal(summaryMarkdown(dir, 'next'),
    '### Changelog fragments in this pull request\n\n- `changelog.d/fix-a.md`: added, sections: Added, Fixed\n');
});

test('a changed fragment is listed as changed, a deleted one is not', (t) => {
  const { dir, g } = repo(t);
  g('checkout', '-q', 'next');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'keep.md'), '### Fixed\n- Old wording.\n');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'gone.md'), '### Fixed\n- Removed later.\n');
  g('add', '-A'); g('commit', '-qm', 'base fragments');
  g('checkout', '-q', 'feature'); g('merge', '-q', '--ff-only', 'next');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'keep.md'), '### Changed\n- New wording.\n');
  fs.unlinkSync(path.join(dir, 'changelog.d', 'gone.md'));
  g('add', '-A'); g('commit', '-qm', 'edit and delete');
  assert.equal(summaryMarkdown(dir, 'next'),
    '### Changelog fragments in this pull request\n\n- `changelog.d/keep.md`: changed, sections: Changed\n');
});

test('the job summary says so when no fragment changed, and shows unusual names in a code span', (t) => {
  const { dir, g } = repo(t);
  assert.equal(summaryMarkdown(dir, 'next'),
    '### Changelog fragments in this pull request\n\nNo changelog fragment is added or changed.\n');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'café fix.md'), '### Fixed\n- A fix.\n');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'a`b.md'), 'text\n');
  g('add', '-A'); g('commit', '-qm', 'odd names');
  const md = summaryMarkdown(dir, 'next');
  assert.match(md, /^- `changelog\.d\/café fix\.md`: added, sections: Fixed$/m);
  assert.match(md, /^- `changelog\.d\/a\?b\.md`: added, sections: no sections$/m);
});

test('the failure hint shows a template that parses as a valid fragment', () => {
  const text = fragmentHint();
  const block = text.split('```markdown\n')[1].split('```')[0];
  assert.deepEqual(parseFragment(block, 'hint').errors, []);
  assert.match(text, /changelog\.d\/fix-init-guard\.md/);
  assert.match(text, /no-changelog/);
});

test('a docs-only pull request with no fragment gets a warning; the error check still passes', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'cli.md'), '# CLI\n');
  g('add', '-A'); g('commit', '-qm', 'docs');
  assert.match(docsFragmentWarning(dir, 'next'), /only documentation and adds no changelog\.d\/ fragment/);
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
  assert.equal(docsFragmentWarning(dir, 'next', { skip: true }), null);
  assert.equal(docsFragmentWarning(dir, 'next', { release: true }), null);
});

test('a docs-only pull request that adds a fragment gets no warning', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'cli.md'), '# CLI\n');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'docs-fix.md'), '### Fixed\n- A docs fix.\n');
  g('add', '-A'); g('commit', '-qm', 'docs with fragment');
  assert.equal(docsFragmentWarning(dir, 'next'), null);
});

test('a pull request that changes shipped code is not docs-only: no docs warning', (t) => {
  const { dir, g } = repo(t);
  fs.writeFileSync(path.join(dir, 'packages', 'zn-gate', 'lib', 'a.js'), '2\n');
  g('commit', '-qam', 'code');
  assert.equal(docsFragmentWarning(dir, 'next'), null);
});

test('warn-docs prints a GitHub warning and exits 0 for a docs-only pull request', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'cli.md'), '# CLI\n');
  g('add', '-A'); g('commit', '-qm', 'docs');
  const script = fileURLToPath(new URL('./changelog.mjs', import.meta.url));
  const env = { ...process.env, CHANGELOG_SKIP: '0', CHANGELOG_RELEASE: '0' };
  const r = spawnSync(process.execPath, [script, 'warn-docs', '--base', 'next'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^::warning title=Changelog fragment::this pull request changes only documentation/m);
});

test('amend adds late fragments to an existing release section and deletes them; release-check sees leftovers', (t) => {
  const { dir } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'README.md'), 'how to\n');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'feat-x.md'), '### Added\n- Feature X.\n');
  assemble(dir, '1.1.0', '2026-02-01');
  assert.deepEqual(releaseCheck(dir, '1.1.0'), []);
  assert.match(releaseCheck(dir, '1.2.0').join(), /no "## \[1\.2\.0\] - <date>" section/);
  fs.writeFileSync(path.join(dir, 'changelog.d', 'late-fix.md'), '### Security\n- Late security fix.\n  Second line.\n### Added\n- Late feature.\n');
  assert.match(releaseCheck(dir, '1.1.0').join(), /1 fragment\(s\) that are not in the 1\.1\.0 notes: changelog\.d\/late-fix\.md/);
  assert.throws(() => assemble(dir, '1.1.0', '2026-02-01'), /already has a section/);
  amend(dir, '1.1.0');
  const out = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  assert.match(out, /## \[Unreleased\]\n\n## \[1\.1\.0\] - 2026-02-01\n\n### Added\n- Feature X\.\n- Late feature\.\n\n### Fixed\n- An old fix still under Unreleased\.\n\n### Security\n- Late security fix\.\n  Second line\.\n\n## \[1\.0\.0\] - 2026-01-01\n\n### Added\n- First release\.\n/);
  assert.equal(fs.existsSync(path.join(dir, 'changelog.d', 'late-fix.md')), false);
  assert.equal(fs.existsSync(path.join(dir, 'changelog.d', 'README.md')), true);
  assert.deepEqual(releaseCheck(dir, '1.1.0'), []);
  assert.throws(() => amend(dir, '1.1.0'), /nothing to amend/);
  assert.throws(() => amend(dir, '9.9.9'), /no section for 9\.9\.9/);
});

test('amend keeps a release introduction above the first heading', (t) => {
  const { dir } = repo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG.replace('## [1.0.0] - 2026-01-01\n\n', '## [1.0.0] - 2026-01-01\n\nThe first release.\n\n'));
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'late.md'), '### Fixed\n- Late fix.\n');
  amend(dir, '1.0.0');
  const out = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  assert.match(out, /## \[1\.0\.0\] - 2026-01-01\n\nThe first release\.\n\n### Added\n- First release\.\n\n### Fixed\n- Late fix\.\n$/);
});

test('the shipped-path rules cover code, manifests, the plugin, the Action and Cargo.toml; tests and fixtures under them do not count', () => {
  for (const f of ['src/index.ts', '.cursor-plugin/plugin.json', 'action.yml', 'Cargo.toml', 'packages/zn-gate-py/pyproject.toml', 'packages/zn-gate/package.json']) {
    assert.equal(needsFragment(f), true, f);
  }
  for (const f of ['packages/zn-gate/lib/__tests__/a.js', 'packages/zn-gate/lib/fixtures/a.json', 'packages/zn-gate/lib/x.test.ts']) {
    assert.equal(needsFragment(f), false, f);
  }
});

test('a continuation line is indented by exactly two spaces and must follow a bullet', () => {
  assert.match(parseFragment('### Fixed\n- One.\n    four spaces.\n').errors.join(), /only/);
  assert.match(parseFragment('### Fixed\n  text under a heading with no bullet\n').errors.join(), /only/);
});

test('an [Unreleased] heading with no bullets yet still assembles a release', (t) => {
  const { dir } = repo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n## [1.0.0] - 2026-01-01\n\n### Added\n- First release.\n');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'feat.md'), '### Added\n- New thing.\n');
  assemble(dir, '1.1.0', '2026-02-01');
  assert.match(fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), /## \[1\.1\.0\] - 2026-02-01\n\n### Added\n- New thing\.\n/);
});

test('assemble, amend and release-check refuse a malformed version, and assemble a malformed date', (t) => {
  const { dir } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'f.md'), '### Added\n- Thing.\n');
  assert.throws(() => assemble(dir, '1.1', '2026-02-01'), /version must look like 1\.2\.3/);
  assert.throws(() => assemble(dir, '1.1.0', '01-02-2026'), /date must look like/);
  assert.throws(() => amend(dir, 'v1.1.0'), /version must look like 1\.2\.3/);
  assert.deepEqual(releaseCheck(dir, '1.1'), ['version must look like 1.2.3']);
  assert.equal(fs.existsSync(path.join(dir, 'changelog.d', 'f.md')), true);
});

test('assemble and amend write nothing when a fragment is malformed', (t) => {
  const { dir } = repo(t);
  const before = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'bad.md'), 'just text\n');
  assert.throws(() => assemble(dir, '1.1.0', '2026-02-01'), /only "### <Section>"/);
  assert.equal(fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(dir, 'changelog.d', 'bad.md')), true);
  assert.throws(() => amend(dir, '1.0.0'), /only "### <Section>"/);
  assert.equal(fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), before);
});

test('assemble refuses to write an empty release', (t) => {
  const { dir } = repo(t);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n\n### Added\n- First release.\n');
  assert.throws(() => assemble(dir, '1.1.0', '2026-02-01'), /nothing to release/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), /1\.1\.0/);
});

test('parseNameStatus reads a rename or copy as two paths and keeps the status', () => {
  assert.deepEqual(parseNameStatus('R100\u0000changelog.d/old.md\u0000changelog.d/new.md\u0000M\u0000src/x.ts\u0000'),
    [{ status: 'R100', file: 'changelog.d/new.md' }, { status: 'M', file: 'src/x.ts' }]);
  assert.deepEqual(parseNameStatus('C075\u0000src/a.ts\u0000src/b.ts\u0000'), [{ status: 'C075', file: 'src/b.ts' }]);
  assert.deepEqual(parseNameStatus(''), []);
});

test('deleting a fragment in a pull request needs no new fragment and is not read', (t) => {
  const { dir, g } = repo(t);
  g('checkout', '-q', 'next');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'gone.md'), '### Fixed\n- Shipped already.\n');
  g('add', '-A'); g('commit', '-qm', 'base fragment');
  g('checkout', '-q', 'feature'); g('merge', '-q', '--ff-only', 'next');
  fs.unlinkSync(path.join(dir, 'changelog.d', 'gone.md'));
  g('add', '-A'); g('commit', '-qm', 'delete');
  assert.deepEqual(checkPullRequest(dir, 'next').errors, []);
});

test('a release branch with shipped code and no fragment passes the check', (t) => {
  const { dir, g } = repo(t);
  fs.writeFileSync(path.join(dir, 'packages', 'zn-gate', 'lib', 'a.js'), '2\n');
  g('commit', '-qam', 'code');
  assert.deepEqual(checkPullRequest(dir, 'next', { release: true }).errors, []);
});

test('a folder named docs that is not at the top does not make a pull request docs-only', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'scripts', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'docs', 'build.js'), 'x\n');
  g('add', '-A'); g('commit', '-qm', 'script');
  assert.equal(docsFragmentWarning(dir, 'next'), null);
});

test('a fragment in a subfolder is listed in the job summary as not a valid fragment', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'changelog.d', 'sub', 'x.md'), '### Fixed\n- A fix.\n');
  g('add', '-A'); g('commit', '-qm', 'sub');
  assert.match(summaryMarkdown(dir, 'next'), /^- `changelog\.d\/sub\/x\.md`: added, sections: not a valid fragment$/m);
});

test('a duplicated [Unreleased] entry must be moved once for each time it was removed', (t) => {
  const { dir, g } = repo(t);
  g('checkout', '-q', 'next');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n### Fixed\n- Same entry.\n- Same entry.\n\n## [1.0.0] - 2026-01-01\n\n### Added\n- First release.\n');
  g('add', '-A'); g('commit', '-qm', 'duplicates');
  g('checkout', '-q', 'feature'); g('merge', '-q', '--ff-only', 'next');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n\n### Added\n- First release.\n');
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'same.md'), '### Fixed\n- Same entry.\n');
  g('add', '-A'); g('commit', '-qm', 'move one');
  assert.match(checkPullRequest(dir, 'next').errors.join(), /lost an entry that is not in a changelog\.d\/ fragment of this pull request/);
});

test('the check command: a skip or release run passes, the job summary gets the failure, and --base is required', (t) => {
  const { dir, g } = repo(t);
  fs.writeFileSync(path.join(dir, 'packages', 'zn-gate', 'lib', 'a.js'), '2\n');
  g('commit', '-qam', 'code');
  const summary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-summary-')), 'summary.md');
  const failed = cli(dir, ['check', '--base', 'next'], { GITHUB_STEP_SUMMARY: summary });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /adds no changelog\.d\/ fragment/);
  assert.match(fs.readFileSync(summary, 'utf8'), /### Changelog check failed/);
  assert.equal(cli(dir, ['check', '--base', 'next'], { CHANGELOG_RELEASE: '1' }).status, 0);
  assert.equal(cli(dir, ['check', '--base', 'next'], { CHANGELOG_SKIP: '1' }).status, 0);
  const noBase = cli(dir, ['check']);
  assert.equal(noBase.status, 1);
  assert.match(noBase.stderr, /needs --base/);
});

test('warn-docs is silent when CHANGELOG_SKIP or CHANGELOG_RELEASE is set', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'cli.md'), '# CLI\n');
  g('add', '-A'); g('commit', '-qm', 'docs');
  assert.match(cli(dir, ['warn-docs', '--base', 'next']).stdout, /::warning title=Changelog fragment::/);
  assert.equal(cli(dir, ['warn-docs', '--base', 'next'], { CHANGELOG_SKIP: '1' }).stdout.trim(), 'changelog docs check OK: no warning');
  assert.equal(cli(dir, ['warn-docs', '--base', 'next'], { CHANGELOG_RELEASE: '1' }).stdout.trim(), 'changelog docs check OK: no warning');
});

test('preview prints the next section and fails on a malformed fragment', (t) => {
  const { dir } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'feat.md'), '### Added\n- New thing.\n');
  const ok = cli(dir, ['preview']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, '### Added\n- New thing.\n\n### Fixed\n- An old fix still under Unreleased.\n');
  fs.writeFileSync(path.join(dir, 'changelog.d', 'bad.md'), 'just text\n');
  assert.equal(cli(dir, ['preview']).status, 1);
});

test('release-check exits 1 when the section is missing, and an unknown command exits 2', (t) => {
  const { dir } = repo(t);
  assert.equal(cli(dir, ['release-check', '--version', '9.9.9']).status, 1);
  assert.equal(cli(dir, ['nonsense']).status, 2);
});

test('summary prints the fragments and writes the same text to the job summary file', (t) => {
  const { dir, g } = repo(t);
  fs.mkdirSync(path.join(dir, 'changelog.d'));
  fs.writeFileSync(path.join(dir, 'changelog.d', 'fix-a.md'), '### Fixed\n- A fix.\n');
  g('add', '-A'); g('commit', '-qm', 'fragment');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-summary-')), 'summary.md');
  const r = cli(dir, ['summary', '--base', 'next'], { GITHUB_STEP_SUMMARY: file });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /`changelog\.d\/fix-a\.md`: added, sections: Fixed/);
  assert.equal(fs.readFileSync(file, 'utf8'), r.stdout);
});
