// Tests for check-public-facts.mjs: run with `node --test .github/scripts/check-public-facts.test.mjs`.
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { check, compareVersions, getPath, pinnedFiles, pyVersion, isPrerelease, checkStatusSamples, codeRuleVersions, previousRelease, publishedVersions } from './check-public-facts.mjs';

const FACTS = {
  version: {
    value: '2.0.0',
    files: [
      { file: 'pkg/package.json', json: 'version' },
      { file: 'pkg/server.json', json: 'packages.0.version' },
      { file: 'py/pyproject.toml', regex: '^version = "([^"]+)"' },
    ],
    pinsExclude: ['CHANGELOG.md', 'pkg/test/'],
    allowPins: [{ file: 'docs/old.md', pin: 'zn-gate@1.0.0' }],
  },
  text: [{ id: 'agents', files: ['README.md'], must: ['Claude Code, Cursor'], forbid: ['Hermes'] }],
  fields: [{ id: 'license', value: 'MIT', files: [{ file: 'pkg/package.json', json: 'license' }] }],
};

const GOOD = {
  'pkg/package.json': JSON.stringify({ version: '2.0.0', license: 'MIT' }),
  'pkg/server.json': JSON.stringify({ packages: [{ version: '2.0.0' }] }),
  'py/pyproject.toml': '[project]\nname = "x"\nversion = "2.0.0"\n',
  'README.md': 'Works with Claude Code, Cursor.\n\n    npx -y zn-gate@2.0.0 init\n',
  'docs/old.md': 'Attestations: npm view zn-gate@1.0.0 dist.attestations\n',
  'CHANGELOG.md': 'zn-gate@1.0.0 was the first release\n',
  'pkg/test/a.json': '{"cmd": "npx zn-gate@0.1.0"}',
  'pkg/index.js': 'zn-gate@0.0.1 in code is not checked',
};

const run = (files) => check(FACTS, Object.keys(files), (f) => {
  if (!(f in files)) throw new Error('missing');
  return files[f];
});

test('a consistent repository has no differences', () => {
  assert.deepEqual(run(GOOD), []);
});

test('a manifest with another version is reported', () => {
  const errs = run({ ...GOOD, 'pkg/server.json': JSON.stringify({ packages: [{ version: '1.9.0' }] }) });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /pkg\/server\.json \(packages\.0\.version\): version 1\.9\.0, public-facts\.json says 2\.0\.0/);
});

test('a missing version is reported, not ignored', () => {
  const errs = run({ ...GOOD, 'py/pyproject.toml': '[project]\nname = "x"\n' });
  assert.match(errs.join('\n'), /py\/pyproject\.toml: version not found/);
});

test('pinned references in docs must match, with their line', () => {
  const errs = run({ ...GOOD, 'README.md': GOOD['README.md'] + '\nSee https://github.com/usezn/zn/blob/v1.9.0/docs/compat.md\nusezn/zn@v1.9.0 and --ref v1.9.0\n' });
  assert.equal(errs.length, 3, errs.join('\n'));
  assert.match(errs[0], /^README\.md:\d+: pins /);
});

test('excluded paths, code files and allowed pins are not checked', () => {
  assert.deepEqual(pinnedFiles(Object.keys(GOOD), FACTS.version.pinsExclude).sort(), ['README.md', 'docs/old.md', 'pkg/package.json', 'pkg/server.json']);
  const errs = run({ ...GOOD, 'docs/old.md': 'npm view zn-gate@1.0.1 dist.attestations\n' });
  assert.equal(errs.length, 1, 'only the allowed exact pin passes');
});

test('required and forbidden text', () => {
  const errs = run({ ...GOOD, 'README.md': 'Works with Claude Code and Hermes.\n' });
  assert.equal(errs.length, 2);
  assert.match(errs.join('\n'), /does not say "Claude Code, Cursor"/);
  assert.match(errs.join('\n'), /says "Hermes"/);
});

test('{minor} in a text fact follows the release line', () => {
  const facts = { ...FACTS, text: [{ id: 'supported', files: ['SECURITY.md'], must: ['| {minor}.x | yes |'] }] };
  const files = { ...GOOD, 'SECURITY.md': '| 2.0.x | yes |\n' };
  const runWith = (fs) => check(facts, Object.keys(fs), (f) => {
    if (!(f in fs)) throw new Error('missing');
    return fs[f];
  });
  assert.deepEqual(runWith(files), []);
  assert.deepEqual(runWith({ ...files, 'SECURITY.md': '|  2.0.x   |\tyes |\n' }), []);
  const errs = runWith({ ...files, 'SECURITY.md': '| 1.8.x | yes |\n' });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /does not say "\| 2\.0\.x \| yes \|"/);
});

test('field values and missing files', () => {
  const files = { ...GOOD, 'pkg/package.json': JSON.stringify({ version: '2.0.0', license: 'ISC' }) };
  assert.match(run(files).join('\n'), /license is ISC, public-facts\.json says MIT/);
  const { ['README.md']: _, ...noReadme } = GOOD;
  assert.match(run(noReadme).join('\n'), /README\.md: file not found/);
});

test('a field with maxLength fails when its value is longer', () => {
  const facts = { ...FACTS, fields: [{ ...FACTS.fields[0], maxLength: 2 }] };
  const read = (f) => GOOD[f];
  assert.match(check(facts, Object.keys(GOOD), read).join('\n'), /license: 3 characters, over the 2/);
  assert.deepEqual(check({ ...facts, fields: [{ ...facts.fields[0], maxLength: 3 }] }, Object.keys(GOOD), read), []);
});

test('getPath reads array indexes', () => {
  assert.equal(getPath({ a: [{ b: 1 }] }, 'a.0.b'), 1);
  assert.equal(getPath({}, 'a.0.b'), undefined);
});

test('the version in prose is checked too', () => {
  const prose = 'It installs zn-gate 1.9.0, pins zn-gate **1.9.0**, needs exactly version 1.9.0 and the `v1.9.0` tag.\n';
  const errs = run({ ...GOOD, 'README.md': GOOD['README.md'] + prose });
  assert.equal(errs.length, 4, errs.join('\n'));
  assert.deepEqual(run({ ...GOOD, 'README.md': GOOD['README.md'] + prose.replace(/1\.9\.0/g, '2.0.0') }), []);
});

test('the plugin follows its own version (pluginVersion)', () => {
  const facts = {
    version: { value: '2.0.0', files: [{ file: 'pkg.json', json: 'version' }], pinsExclude: ['plugins/'] },
    pluginVersion: { value: '1.9.0', files: [{ file: 'plugins/p.json', json: 'version' }], pins: ['plugins/'] },
  };
  const tree = {
    'pkg.json': '{"version":"2.0.0"}',
    'plugins/p.json': '{"version":"1.9.0"}',
    'plugins/README.md': 'npm install -g zn-gate@1.9.0',
    'README.md': 'npm install -g zn-gate@2.0.0',
  };
  const read = (f) => { if (!(f in tree)) throw new Error('missing'); return tree[f]; };
  assert.deepEqual(check(facts, Object.keys(tree), read), []);
  tree['plugins/README.md'] = 'npm install -g zn-gate@2.0.0';
  const errs = check(facts, Object.keys(tree), read);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /plugins\/README\.md:1: pins zn-gate@2\.0\.0, public-facts\.json pluginVersion says 1\.9\.0/);
  tree['plugins/README.md'] = 'npm install -g zn-gate@1.9.0';
  tree['plugins/p.json'] = '{"version":"2.0.0"}';
  assert.match(check(facts, Object.keys(tree), read)[0], /plugins\/p\.json \(version\): version 2\.0\.0, public-facts\.json pluginVersion says 1\.9\.0/);
});

test('plugin pin differences can be reported as warnings, other differences still fail', () => {
  const facts = {
    version: { value: '2.0.0', files: [{ file: 'pkg.json', json: 'version' }], pinsExclude: ['plugins/'] },
    pluginVersion: { value: '2.0.0', files: [{ file: 'plugins/p.json', json: 'version' }], pins: ['plugins/'] },
  };
  const tree = {
    'pkg.json': '{"version":"2.0.0"}',
    'plugins/p.json': '{"version":"1.9.0"}',
    'plugins/README.md': 'npm install -g zn-gate@1.9.0',
  };
  const read = (f) => { if (!(f in tree)) throw new Error('missing'); return tree[f]; };
  assert.equal(check(facts, Object.keys(tree), read).length, 2);
  const pluginWarnings = [];
  assert.deepEqual(check(facts, Object.keys(tree), read, { pluginWarnings }), []);
  assert.equal(pluginWarnings.length, 2);
  tree['pkg.json'] = '{"version":"1.9.0"}';
  const errs = check(facts, Object.keys(tree), read, { pluginWarnings: [] });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^pkg\.json \(version\): version 1\.9\.0, public-facts\.json says 2\.0\.0/);
});

test('with plugin warnings, a half-done pin or an unrelated plugin version still fails', () => {
  const facts = {
    version: { value: '2.0.0', files: [{ file: 'pkg.json', json: 'version' }], pinsExclude: ['plugins/'] },
    pluginVersion: { value: '1.9.0', files: [{ file: 'plugins/p.json', json: 'version' }, { file: 'plugins/q.json', json: 'version' }], pins: ['plugins/'] },
  };
  const tree = { 'pkg.json': '{"version":"2.0.0"}', 'plugins/p.json': '{"version":"1.9.0"}', 'plugins/q.json': '{"version":"2.0.0"}' };
  const read = (f) => { if (!(f in tree)) throw new Error('missing'); return tree[f]; };
  let pluginWarnings = [];
  let errs = check(facts, Object.keys(tree), read, { pluginWarnings });
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /plugin manifests disagree on the version \(1\.9\.0, 2\.0\.0\)/);
  assert.equal(pluginWarnings.length, 1);
  tree['plugins/p.json'] = '{"version":"1.7.0"}';
  tree['plugins/q.json'] = '{"version":"1.7.0"}';
  pluginWarnings = [];
  errs = check(facts, Object.keys(tree), read, { pluginWarnings });
  assert.equal(errs.length, 2, errs.join('\n'));
  assert.equal(pluginWarnings.length, 0);
});

// examplesVersion against version: final releases only.
const withExamples = (version, examples) => {
  const facts = { ...FACTS, version: { ...FACTS.version, value: version }, examplesVersion: { value: examples }, docsVersion: { value: '1.0.0' } };
  const tree = {
    'pkg/package.json': JSON.stringify({ version, license: 'MIT' }),
    'pkg/server.json': JSON.stringify({ packages: [{ version }] }),
    'py/pyproject.toml': `[project]\nversion = "${version}"\n`,
    'README.md': 'Works with Claude Code, Cursor.\n',
  };
  const warnings = [];
  const errs = check(facts, Object.keys(tree), (f) => tree[f], { warnings });
  return { errs, warnings };
};

test('final release: examplesVersion equal passes without warning', () => {
  assert.deepEqual(withExamples('2.0.0', '2.0.0'), { errs: [], warnings: [] });
});

test('final release: examplesVersion ahead of version fails', () => {
  const { errs } = withExamples('2.0.0', '2.1.0');
  assert.equal(errs.length, 1);
  assert.match(errs[0], /examplesVersion 2\.1\.0 is ahead of version 2\.0\.0/);
  assert.equal(withExamples('2.0.0', '2.0.0-rc.1').errs.length, 0, 'a prerelease of the same version is behind, not ahead');
  assert.equal(withExamples('2.0.0', '2.0.1').errs.length, 1);
});

test('final release: only the base X.Y.Z of examplesVersion is compared', () => {
  assert.deepEqual(withExamples('2.0.0', '2.0.0'), { errs: [], warnings: [] }, 'final vs final');
  assert.deepEqual(withExamples('2.0.0', '2.0.0-rc.1'), { errs: [], warnings: [] }, 'rc.1 of X.Y.Z vs final X.Y.Z');
  assert.deepEqual(withExamples('2.0.0', '2.0.0-beta.3'), { errs: [], warnings: [] }, 'beta of X.Y.Z vs final X.Y.Z');
  assert.deepEqual(withExamples('2.0.0', '2.1.0-rc.1'), { errs: [], warnings: [] }, 'a published rc of a later base is not ahead');
  const behind = withExamples('2.1.0', '2.0.0-rc.1');
  assert.equal(behind.errs.length, 1, 'an rc of an older release line fails');
  assert.match(behind.errs[0], /examplesVersion 2\.0\.0-rc\.1 is on an older release line than version 2\.1\.0/);
});

test('final release: examples on an older release line fail', () => {
  for (const ex of ['1.13.1', '1.12.0', '1.13.9']) {
    const { errs, warnings } = withExamples('1.14.0', ex);
    assert.equal(errs.length, 1, ex);
    assert.ok(errs[0].includes('examplesVersion ' + ex + ' is on an older release line than version 1.14.0'), errs[0]);
    assert.deepEqual(warnings, [], ex);
  }
});

test('final release: the same release line with a lower patch only warns', () => {
  const { errs, warnings } = withExamples('1.13.2', '1.13.1');
  assert.deepEqual(errs, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /examplesVersion 1\.13\.1 is behind the final release 1\.13\.2/);
});

test('the development branch may pin the published release candidate of the next minor', () => {
  assert.deepEqual(withExamples('1.13.1', '1.14.0-rc.1'), { errs: [], warnings: [] });
  assert.deepEqual(withExamples('1.14.0', '1.14.0-rc.1'), { errs: [], warnings: [] }, 'the final may still pin its rc');
  assert.equal(withExamples('1.13.1', '1.14.0').errs.length, 1, 'a final examplesVersion ahead still fails');
});

test('pre-release: examplesVersion is not checked', () => {
  for (const ex of ['1.9.0', '2.0.0-rc.1', '2.0.0', '3.0.0']) {
    assert.deepEqual(withExamples('2.0.0-rc.1', ex), { errs: [], warnings: [] }, ex);
  }
});

test('final release: a malformed examplesVersion is reported; other versions are skipped', () => {
  assert.match(withExamples('2.0.0', 'latest').errs.join(' '), /examplesVersion latest is not a version/);
  assert.deepEqual(withExamples('2.0', '9.9.9').errs, [], 'not a final X.Y.Z: skipped, manifests agree');
});

test('a facts file without examplesVersion is unchanged', () => {
  assert.deepEqual(run(GOOD), []);
});

test('compareVersions orders prereleases before their release', () => {
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0-rc.2', '1.0.0-rc.10'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('x', '1.0.0'), null);
});

// Pre-releases: the release branch of 1.14.0-rc.1 keeps docs and examples on the last published release.
const RC = {
  version: {
    value: '2.1.0-rc.1',
    files: [
      { file: 'pkg/package.json', json: 'version' },
      { file: 'py/pyproject.toml', regex: '^version = "([^"]+)"', python: true },
    ],
    pinsExclude: ['CHANGELOG.md'],
  },
  docsVersion: { value: '2.0.0' },
  examplesVersion: {
    value: '2.0.0',
    files: [
      { file: 'examples/py/requirements.txt', regex: '^zn-gate==(\\S+)$', python: true },
      { file: 'examples/js/package.json', json: 'dependencies.zn-gate' },
    ],
  },
  text: [{ id: 'supported versions', files: ['SECURITY.md'], must: ['| {minor}.x |'] }],
};

const RC_GOOD = {
  'pkg/package.json': JSON.stringify({ version: '2.1.0-rc.1' }),
  'py/pyproject.toml': '[project]\nversion = "2.1.0rc1"\n',
  'examples/py/requirements.txt': 'zn-gate==2.0.0\n',
  'examples/js/package.json': JSON.stringify({ dependencies: { 'zn-gate': '2.0.0' } }),
  'README.md': 'Install: npx -y zn-gate@2.0.0 init\n',
  'SECURITY.md': '| 2.0.x | yes |\n',
};

const runWith = (facts, files) => check(facts, Object.keys(files), (f) => {
  if (!(f in files)) throw new Error('missing');
  return files[f];
});

test('pyVersion and isPrerelease', () => {
  assert.equal(pyVersion('1.14.0-rc.1'), '1.14.0rc1');
  assert.equal(pyVersion('1.14.0-alpha.2'), '1.14.0a2');
  assert.equal(pyVersion('1.14.0-beta.3'), '1.14.0b3');
  assert.equal(pyVersion('1.14.0'), '1.14.0');
  assert.equal(isPrerelease('1.14.0-rc.1'), true);
  assert.equal(isPrerelease('1.14.0'), false);
});

test('a pre-release branch is consistent: PyPI form, docs and SECURITY on the last final, examples published', () => {
  assert.deepEqual(runWith(RC, RC_GOOD), []);
});

test('on a pre-release, the Python files must carry the PyPI form', () => {
  const errs = runWith(RC, { ...RC_GOOD, 'py/pyproject.toml': '[project]\nversion = "2.1.0-rc.1"\n' });
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /py\/pyproject\.toml: version 2\.1\.0-rc\.1, public-facts\.json says 2\.1\.0rc1/);
});

test('on a pre-release, docs pins and {minor} follow docsVersion, not the pre-release', () => {
  const errs = runWith(RC, { ...RC_GOOD, 'README.md': 'npx -y zn-gate@2.1.0-rc.1 init\n', 'SECURITY.md': '| 2.1.x | yes |\n' });
  assert.equal(errs.length, 2, errs.join('\n'));
  assert.match(errs.join('\n'), /README\.md:1: pins zn-gate@2\.1\.0-rc\.1, public-facts\.json docsVersion says 2\.0\.0/);
  assert.match(errs.join('\n'), /SECURITY\.md: does not say "\| 2\.0\.x \|"/);
});

test('a pre-release without docsVersion fails with the reason', () => {
  const { docsVersion, ...noDocs } = RC;
  const errs = runWith(noDocs, RC_GOOD);
  assert.match(errs.join('\n'), /2\.1\.0-rc\.1 is a pre-release, so docsVersion .* is required/);
});

test('the examples follow examplesVersion, in the PyPI form for requirements', () => {
  const published = { ...RC, examplesVersion: { ...RC.examplesVersion, value: '2.1.0-rc.1' } };
  const files = {
    ...RC_GOOD,
    'examples/py/requirements.txt': 'zn-gate==2.1.0rc1\n',
    'examples/js/package.json': JSON.stringify({ dependencies: { 'zn-gate': '2.1.0-rc.1' } }),
  };
  assert.deepEqual(runWith(published, files), []);
  const errs = runWith(RC, files);
  assert.equal(errs.length, 2, errs.join('\n'));
  assert.match(errs.join('\n'), /examples\/py\/requirements\.txt: version 2\.1\.0rc1, public-facts\.json examplesVersion says 2\.0\.0/);
});

test('on a final release docsVersion is not used', () => {
  // examplesVersion is left out here: this test is about docsVersion (the examples rule has its own tests)
  const final = { ...RC, version: { ...RC.version, value: '2.1.0' }, docsVersion: { value: '2.0.0' }, examplesVersion: undefined };
  const files = {
    ...RC_GOOD,
    'pkg/package.json': JSON.stringify({ version: '2.1.0' }),
    'py/pyproject.toml': '[project]\nversion = "2.1.0"\n',
    'README.md': 'npx -y zn-gate@2.1.0 init\n',
    'SECURITY.md': '| 2.1.x | yes |\n',
  };
  assert.deepEqual(runWith(final, files), []);
});

test('docsVersion.files follow the last final release on a pre-release and the release on a final', () => {
  const rev = { file: 'README.md', regex: 'rev: v([0-9][^,\\s]*), hooks:' };
  const withRev = (facts) => ({ ...facts, docsVersion: { ...facts.docsVersion, files: [rev] } });
  const readme = (v) => `Install: npx -y zn-gate@${v} init\nrepos: [{rev: v${v}, hooks: []}]\n`;
  // Pre-release: the rev stays on the last final release.
  assert.deepEqual(runWith(withRev(RC), { ...RC_GOOD, 'README.md': readme('2.0.0') }), []);
  const errs = runWith(withRev(RC), { ...RC_GOOD, 'README.md': 'Install: npx -y zn-gate@2.0.0 init\nrepos: [{rev: v2.1.0-rc.1, hooks: []}]\n' });
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /README\.md: version 2\.1\.0-rc\.1, public-facts\.json docsVersion says 2\.0\.0/);
  // Final release: the rev moves with the release.
  const final = { ...withRev(RC), version: { ...RC.version, value: '2.1.0' }, examplesVersion: undefined };
  const files = {
    ...RC_GOOD,
    'pkg/package.json': JSON.stringify({ version: '2.1.0' }),
    'py/pyproject.toml': '[project]\nversion = "2.1.0"\n',
    'README.md': readme('2.1.0'),
    'SECURITY.md': '| 2.1.x | yes |\n',
  };
  assert.deepEqual(runWith(final, files), []);
  const stale = runWith(final, { ...files, 'README.md': 'npx -y zn-gate@2.1.0 init\nrepos: [{rev: v2.0.0, hooks: []}]\n' });
  assert.equal(stale.length, 1, stale.join('\n'));
  assert.match(stale[0], /README\.md: version 2\.0\.0, public-facts\.json version says 2\.1\.0/);
});

test('a short description is checked word for word on each surface', () => {
  const desc = 'Local layer. No account, and nothing is sent by default.';
  const facts = { ...FACTS, fields: [...FACTS.fields, { id: 'short description (MCP Registry)', value: desc, files: [{ file: 'pkg/server.json', json: 'description' }] }] };
  const files = { ...GOOD, 'pkg/server.json': JSON.stringify({ description: desc, packages: [{ version: '2.0.0' }] }) };
  const read = (f) => { if (!(f in files)) throw new Error('missing'); return files[f]; };
  assert.deepEqual(check(facts, Object.keys(files), read), []);
  files['pkg/server.json'] = JSON.stringify({ description: 'Local layer. Sends nothing by default.', packages: [{ version: '2.0.0' }] });
  const errors = check(facts, Object.keys(files), read);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /short description \(MCP Registry\) is Local layer\. Sends nothing/);
});

test('a marketplace add names the plugin tag plugin-v<pluginVersion>, in the form of its agent, on every surface', () => {
  const pf = { ...FACTS, version: { ...FACTS.version, pinsExclude: [...FACTS.version.pinsExclude, 'plugins/'] }, pluginVersion: { value: '1.9.0', files: [], pins: ['plugins/'] } };
  const runP = (files, facts = pf) => check(facts, Object.keys(files), (f) => files[f]);
  const SURFACES = ['README.md', 'packages/zn-gate/README.md', 'plugins/README.md', 'plugins/zn-gate/README.md', 'docs/a.md'];
  const with_ = (f, lines) => ({ ...GOOD, [f]: (GOOD[f] || '') + lines.join('\n') + '\n' });
  const mine = (errs, f) => errs.filter((e) => e.startsWith(f + ':') && /^[^"]*"[^"]*marketplace add/.test(e));
  // Accepted: the plugin tag of the pin (not of the release), with `#` for Claude Code (terminal, /plugin, URL forms) and
  // `--ref` for Codex, in a code block or inline in prose.
  const CLAUDE_OK = [
    'claude plugin marketplace add usezn/zn#plugin-v1.9.0',
    '/plugin marketplace add usezn/zn#plugin-v1.9.0',
    '`claude plugin marketplace add usezn/zn#plugin-v1.9.0`, then `claude plugin install zn-gate@usezn`.',
    'claude plugin marketplace add https://github.com/usezn/zn#plugin-v1.9.0',
    'claude plugin marketplace add https://github.com/usezn/zn.git#plugin-v1.9.0',
  ];
  const CODEX_OK = [
    'codex plugin marketplace add usezn/zn --ref plugin-v1.9.0',
    '(`codex plugin marketplace add usezn/zn --ref plugin-v1.9.0`).',
  ];
  for (const f of SURFACES) assert.deepEqual(runP(with_(f, [...CLAUDE_OK, ...CODEX_OK])), [], f);
  // The tag follows pluginVersion: once the pin is the release, plugin-v2.0.0 is accepted and plugin-v1.9.0 is not.
  const synced = { ...pf, pluginVersion: { ...pf.pluginVersion, value: '2.0.0' } };
  assert.deepEqual(runP(with_('README.md', ['claude plugin marketplace add usezn/zn#plugin-v2.0.0', 'codex plugin marketplace add usezn/zn --ref plugin-v2.0.0']), synced), []);
  assert.match(mine(runP(with_('README.md', ['claude plugin marketplace add usezn/zn#plugin-v1.9.0']), synced), 'README.md').join('\n'), /names the ref "plugin-v1[.]9[.]0", which is not the plugin tag plugin-v2[.]0[.]0/);
  // Refused on every surface, for Claude Code: the untagged form (short, /plugin and URL), the release tag (of the pin and
  // of the release), another plugin tag, a longer or shorter number, a placeholder, a branch or a moving ref, a URL with
  // another ref, and Codex's --ref.
  const BAD_CLAUDE = [
    ['claude plugin marketplace add usezn/zn', /"marketplace add usezn\/zn" names no plugin tag: use usezn\/zn#plugin-v1[.]9[.]0 \(Claude Code\)/],
    ['/plugin marketplace add usezn/zn', /names no plugin tag: use usezn\/zn#plugin-v1[.]9[.]0/],
    ['claude plugin marketplace add https://github.com/usezn/zn.git', /names no plugin tag/],
    ['claude plugin marketplace add usezn/zn#v1.9.0', /names the ref "v1[.]9[.]0", which is not the plugin tag plugin-v1[.]9[.]0: use usezn\/zn#plugin-v1[.]9[.]0/],
    ['claude plugin marketplace add usezn/zn#v2.0.0', /names the ref "v2[.]0[.]0", which is not the plugin tag/],
    ['claude plugin marketplace add usezn/zn#plugin-v1.8.0', /names the ref "plugin-v1[.]8[.]0"/],
    ['claude plugin marketplace add usezn/zn#plugin-v1.9.0.1', /names the ref "plugin-v1[.]9[.]0[.]1"/],
    ['claude plugin marketplace add usezn/zn#plugin-v1.9', /names the ref "plugin-v1[.]9"/],
    ['claude plugin marketplace add usezn/zn#plugin-v1.9.0-rc.1', /names the ref "plugin-v1[.]9[.]0-rc[.]1"/],
    ['claude plugin marketplace add usezn/zn#plugin-vX.Y.Z', /names the ref "plugin-vX[.]Y[.]Z"/],
    ['claude plugin marketplace add usezn/zn#plugin-v<version>', /names the ref "plugin-v<version>"/],
    ['claude plugin marketplace add usezn/zn#main', /names the ref "main"/],
    ['claude plugin marketplace add usezn/zn#vnext', /names the ref "vnext"/],
    ['claude plugin marketplace add https://github.com/usezn/zn#v1.9.0', /names the ref "v1[.]9[.]0"/],
    ['claude plugin marketplace add https://github.com/usezn/zn.git#main', /names the ref "main"/],
    ['claude plugin marketplace add usezn/zn --ref plugin-v1.9.0', /passes the tag with --ref, but Claude Code takes #: use usezn\/zn#plugin-v1[.]9[.]0/],
  ];
  // And for Codex: the untagged form, the release tag, another plugin tag, a placeholder, a branch, a URL with another
  // ref, and Claude Code's `#`.
  const BAD_CODEX = [
    ['codex plugin marketplace add usezn/zn', /names no plugin tag: use usezn\/zn --ref plugin-v1[.]9[.]0 \(Codex\)/],
    ['codex plugin marketplace add https://github.com/usezn/zn', /names no plugin tag: use usezn\/zn --ref plugin-v1[.]9[.]0/],
    ['codex plugin marketplace add usezn/zn --ref v1.9.0', /names the ref "v1[.]9[.]0", which is not the plugin tag plugin-v1[.]9[.]0: use usezn\/zn --ref plugin-v1[.]9[.]0/],
    ['codex plugin marketplace add usezn/zn --ref v2.0.0', /names the ref "v2[.]0[.]0"/],
    ['codex plugin marketplace add usezn/zn --ref plugin-v1.8.0', /names the ref "plugin-v1[.]8[.]0"/],
    ['codex plugin marketplace add usezn/zn --ref plugin-vX.Y.Z', /names the ref "plugin-vX[.]Y[.]Z"/],
    ['codex plugin marketplace add usezn/zn --ref main', /names the ref "main"/],
    ['codex plugin marketplace add https://github.com/usezn/zn --ref vnext', /names the ref "vnext"/],
    ['codex plugin marketplace add usezn/zn#plugin-v1.9.0', /passes the tag with #, but Codex takes --ref: use usezn\/zn --ref plugin-v1[.]9[.]0/],
  ];
  for (const f of SURFACES) {
    for (const [cmd, re] of [...BAD_CLAUDE, ...BAD_CODEX]) {
      const errs = mine(runP(with_(f, [cmd])), f);
      assert.equal(errs.length, 1, `${f}: ${cmd}\n${errs.join('\n')}`);
      assert.match(errs[0], new RegExp(`^${f.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}:\\d+: `), `${f}: ${cmd}`);
      assert.match(errs[0], re, `${f}: ${cmd}`);
    }
  }
  // Each wrong command is reported on its own line, next to correct ones.
  const mixed = runP(with_('docs/a.md', ['claude plugin marketplace add usezn/zn#plugin-v1.9.0', 'claude plugin marketplace add usezn/zn', 'codex plugin marketplace add usezn/zn --ref v1.9.0']));
  assert.deepEqual(mine(mixed, 'docs/a.md').map((e) => e.split(':')[1]), ['2', '3']);
  // Without pluginVersion the tag follows the docs version.
  assert.deepEqual(run(with_('README.md', ['claude plugin marketplace add usezn/zn#plugin-v2.0.0'])), []);
  assert.match(run(with_('README.md', ['claude plugin marketplace add usezn/zn'])).join('\n'), /names no plugin tag: use usezn\/zn#plugin-v2[.]0[.]0/);
  // Another repository whose name starts with usezn/zn is not this one, and the changelog is not an install surface.
  assert.deepEqual(runP(with_('README.md', ['claude plugin marketplace add usezn/zn-algo#v9.9.9', 'claude plugin marketplace add usezn/zn-algo'])), []);
  assert.deepEqual(runP({ ...GOOD, 'CHANGELOG.md': 'claude plugin marketplace add usezn/zn#v2.0.0\nclaude plugin marketplace add usezn/zn\n' }), []);
});

const LIB = {
  'packages/zn-gate/lib/rules.js': "const RULES_VERSION = '2026-11-11.2';\n",
  'packages/zn-gate/lib/scrub/patterns.js': "const SCRUB_RULES_VERSION = '2026-11-11.1';\n",
  'packages/zn-gate/lib/audit/rules.js': "const AUDIT_RULES_VERSION = '2026-11-06.4';\n",
};
const readFrom = (extra) => (f) => {
  const all = { ...LIB, ...extra };
  if (!(f in all)) throw new Error('missing ' + f);
  return all[f];
};

test('the rule versions are read from the three constants in the code', () => {
  const errors = [];
  assert.deepEqual(codeRuleVersions(readFrom({}), errors), { rules: '2026-11-11.2', scrub: '2026-11-11.1', audit: '2026-11-06.4' });
  assert.deepEqual(errors, []);
});

test('a status sample with the versions of the code passes', () => {
  const doc = { 'docs/a.md': 'text\n  Rules Version   : 2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)\n' };
  assert.deepEqual(checkStatusSamples(['docs/a.md'], readFrom(doc)), []);
});

test('an old status sample is reported with its file, line and both versions', () => {
  const doc = { 'docs/a.md': 'one\ntwo\n  Rules Version   : 2026-11-07.1 (scrub 2026-10-31.1, audit 2026-11-06.3)\n' };
  assert.deepEqual(checkStatusSamples(['docs/a.md'], readFrom(doc)), [
    'docs/a.md:3: the zn-gate status sample shows rules 2026-11-07.1 (scrub 2026-10-31.1, audit 2026-11-06.3); the code has 2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)',
  ]);
});

test('only Markdown files are read, and a file without a sample is fine', () => {
  const doc = { 'docs/a.txt': '  Rules Version   : 1 (scrub 2, audit 3)\n', 'docs/b.md': 'no sample here\n' };
  assert.deepEqual(checkStatusSamples(['docs/a.txt', 'docs/b.md'], readFrom(doc)), []);
});

test('a missing version constant is reported instead of passing', () => {
  const read = (f) => { if (f === 'packages/zn-gate/lib/audit/rules.js') return '// moved\n'; return LIB[f]; };
  const errors = checkStatusSamples([], read);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /AUDIT_RULES_VERSION not found/);
});

const TAG = {
  'packages/zn-gate/lib/rules.js': "const RULES_VERSION = '2026-10-28.1';\n",
  'packages/zn-gate/lib/scrub/patterns.js': "const SCRUB_RULES_VERSION = '2026-10-24.1';\n",
  'packages/zn-gate/lib/audit/rules.js': "const AUDIT_RULES_VERSION = '2026-10-23.8';\n",
};
const readAt = (version) => (version === '1.15.0' ? (f) => TAG[f] : null);
const sample = (pkg, rules) => `\`\`\`text\n[+]  zn-gate Status:\n  Package Version : ${pkg}\n  Rules Version   : ${rules}\n\`\`\`\n`;

test('a sample that names a released version is compared with that release, not with the code', () => {
  const ok = { 'docs/a.md': sample('1.15.0', '2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)') };
  assert.deepEqual(checkStatusSamples(['docs/a.md'], readFrom(ok), readAt), []);
  const head = { 'docs/a.md': sample('1.15.0', '2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)') };
  assert.deepEqual(checkStatusSamples(['docs/a.md'], readFrom(head), readAt), [
    'docs/a.md:4: the zn-gate status sample shows rules 2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4); zn-gate 1.15.0 has 2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)',
  ]);
});

test('a sample for a version that has no tag yet (a release being prepared) is compared with the code', () => {
  const doc = { 'docs/a.md': sample('1.16.0', '2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)') };
  assert.deepEqual(checkStatusSamples(['docs/a.md'], readFrom(doc), readAt), []);
});

test('a clone without release tags is reported instead of comparing with the code', () => {
  const doc = { 'docs/a.md': sample('1.15.0', '2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)') };
  const noTags = () => { throw new Error('this clone has no release tags'); };
  const errors = checkStatusSamples(['docs/a.md'], readFrom(doc), noTags);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no release tags/);
});

test('a release tag where a version constant cannot be read is reported, not replaced by the code', () => {
  const doc = { 'docs/a.md': sample('1.15.0', '2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)') };
  const broken = (version) => (version === '1.15.0' ? (f) => (f.endsWith('audit/rules.js') ? '// moved\n' : TAG[f]) : null);
  const errors = checkStatusSamples(['docs/a.md'], readFrom(doc), broken);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^v1\.15\.0: .*AUDIT_RULES_VERSION not found/);
});

// examplesVersion may stay on the last published release while the next one is being cut.
const CHANGELOG = '## [1.17.0] - 2026-11-20\n\n## [1.16.0] - 2026-11-13\n\n## [1.15.0] - 2026-11-06\n';
const withPublished = (version, examples, lastPublished, { changelog = CHANGELOG, ...extraOptions } = {}) => {
  const facts = { ...FACTS, version: { ...FACTS.version, value: version }, examplesVersion: { value: examples, lastPublished }, docsVersion: { value: '1.0.0' } };
  const tree = {
    'pkg/package.json': JSON.stringify({ version, license: 'MIT' }),
    'pkg/server.json': JSON.stringify({ packages: [{ version }] }),
    'py/pyproject.toml': `[project]\nversion = "${version}"\n`,
    'README.md': 'Works with Claude Code, Cursor.\n',
    // lastPublished only counts when it is the release just before version: CHANGELOG has 1.16.0 before 1.17.0
    'CHANGELOG.md': changelog,
  };
  const warnings = [];
  const errs = check(facts, Object.keys(tree), (f) => tree[f], { warnings, ...extraOptions });
  return { errs, warnings };
};

test('final release: examples on the last published version pass while the next release is cut', () => {
  assert.deepEqual(withPublished('1.17.0', '1.16.0', '1.16.0'), { errs: [], warnings: [] });
});

test('final release: examples older than the last published version fail', () => {
  for (const ex of ['1.15.0', '1.15.9', '1.16.0-rc.1']) {
    const { errs } = withPublished('1.17.0', ex, '1.16.0');
    assert.equal(errs.length, 1, ex);
    assert.match(errs[0], /is on an older release line than version 1\.17\.0/, ex);
  }
});

test('lastPublished: previousRelease reads the release just before version, with LF or CRLF', () => {
  assert.equal(previousRelease(() => CHANGELOG, '1.17.0'), '1.16.0');
  assert.equal(previousRelease(() => CHANGELOG.replace(/\n/g, '\r\n'), '1.17.0'), '1.16.0');
  assert.equal(previousRelease(() => CHANGELOG, '9.9.9'), null);
  assert.equal(previousRelease(() => { throw new Error('missing'); }, '1.17.0'), null);
});

test('lastPublished: a tampered value (examples and lastPublished both on a stale release) fails', () => {
  const { errs } = withPublished('1.17.0', '1.15.0', '1.15.0');
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /examplesVersion 1\.15\.0 is on an older release line than version 1\.17\.0/);
});

const NPM = ['1.15.0', '1.16.0-rc.1', '1.16.0', '1.17.0-rc.1'];

test('lastPublished: it must be the highest final release npm published before version', () => {
  assert.deepEqual(withPublished('1.17.0', '1.16.0', '1.16.0', { publishedVersions: NPM }), { errs: [], warnings: [] });
  assert.deepEqual(withPublished('1.17.0', '1.16.0', '1.16.0', { publishedVersions: [...NPM, '1.17.0'] }), { errs: [], warnings: [] }, 'the release itself is out, examples not moved yet');
  assert.deepEqual(withPublished('1.17.0', '1.17.0', '1.17.0', { publishedVersions: [...NPM, '1.17.0'] }), { errs: [], warnings: [] });
  // Lowered examplesVersion and lastPublished, with the CHANGELOG heading edited to match: the registry still serves 1.17.0.
  const tampered = withPublished('1.17.0', '1.15.0', '1.15.0', { publishedVersions: [...NPM, '1.17.0'], changelog: CHANGELOG.replace('## [1.16.0]', '## [1.15.0]') });
  assert.match(tampered.errs.join('\n'), /lastPublished 1\.15\.0 is not the release published on npm just before 1\.17\.0 \(1\.16\.0\)/);
  assert.match(tampered.errs.join('\n'), /older release line/);
  // lastPublished ahead of what npm has (not published yet) fails too.
  assert.match(withPublished('1.17.0', '1.16.0', '1.16.0', { publishedVersions: ['1.15.0'] }).errs.join('\n'), /not the release published on npm just before 1\.17\.0 \(1\.15\.0\)/);
});

test('lastPublished: an unreachable registry fails closed in CI and falls back to the changelog elsewhere', () => {
  assert.match(withPublished('1.17.0', '1.16.0', '1.16.0', { publishedVersions: null, requirePublished: true }).errs.join('\n'), /could not be checked against npm/);
  assert.deepEqual(withPublished('1.17.0', '1.16.0', '1.16.0', { publishedVersions: null, requirePublished: false }), { errs: [], warnings: [] });
  // Offline fallback still compares with the changelog.
  assert.match(withPublished('1.17.0', '1.15.0', '1.15.0', { publishedVersions: null, requirePublished: false }).errs.join('\n'), /older release line/);
});

test('publishedVersions drops every inherited npm and Node TLS setting and requires TLS verification', () => {
  // A synthetic environment is passed in, so the test never weakens TLS for the running process.
  const baseEnv = {
    PATH: '/usr/bin',
    npm_config_strict_ssl: 'false',
    NPM_CONFIG_STRICT_SSL: 'false',
    npm_config_cafile: '/example/ca.pem',
    npm_config_proxy: 'http://proxy.example.invalid:8080',
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    NODE_EXTRA_CA_CERTS: '/example/extra-ca.pem',
    NODE_OPTIONS: '--require /example/hook.js',
  };
  let seen;
  const out = publishedVersions((cmd, args, opts) => { seen = { args, opts }; return '["1.0.0"]'; }, baseEnv);
  assert.deepEqual(out, ['1.0.0']);
  assert.ok(seen.args.includes('--strict-ssl=true'));
  assert.equal(seen.opts.env.npm_config_strict_ssl, 'true');
  assert.equal(seen.opts.env.PATH, '/usr/bin');
  for (const k of Object.keys(seen.opts.env)) {
    assert.ok(!/^(NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_OPTIONS)$/i.test(k), k);
    if (/^npm_config_/i.test(k)) assert.ok(['npm_config_strict_ssl', 'npm_config_userconfig', 'npm_config_globalconfig'].includes(k), k);
  }
  // The caller's object is left untouched.
  assert.equal(baseEnv.NODE_TLS_REJECT_UNAUTHORIZED, '0');
});

test('publishedVersions: parses the npm list, a single version and fails closed on odd output', () => {
  const calls = [];
  const ok = publishedVersions((cmd, args) => { calls.push(args.join(' ')); return JSON.stringify(['1.16.0', '1.17.0-rc.1']); });
  assert.deepEqual(ok, ['1.16.0', '1.17.0-rc.1']);
  assert.match(calls[0], /view zn-gate versions --json/);
  assert.deepEqual(publishedVersions(() => '"1.0.0"\n'), ['1.0.0']);
  assert.equal(publishedVersions(() => 'npm error 404'), null);
  assert.equal(publishedVersions(() => '[]'), null);
  assert.equal(publishedVersions(() => '["1.0.0", 5]'), null);
  assert.equal(publishedVersions(() => { throw new Error('offline'); }), null);
});

test('publishedVersions: asks the public registry from a neutral directory with a clean environment', () => {
  const saved = { a: process.env.npm_config_registry, b: process.env.NPM_CONFIG_REGISTRY, c: process.env['npm_config_@usezn:registry'] };
  process.env.npm_config_registry = 'https://fake.invalid/';
  process.env.NPM_CONFIG_REGISTRY = 'https://fake.invalid/';
  process.env['npm_config_@usezn:registry'] = 'https://fake.invalid/';
  try {
    let seen;
    // A project .npmrc sits in the repository root; npm runs in the temp directory, so it is never read.
    const out = publishedVersions((cmd, args, opts) => { seen = { args, opts }; return '["1.0.0"]'; });
    assert.deepEqual(out, ['1.0.0']);
    assert.ok(seen.args.includes('--registry=https://registry.npmjs.org/'));
    assert.equal(seen.opts.cwd, tmpdir());
    for (const k of Object.keys(seen.opts.env)) assert.ok(!/^npm_config_(registry|@.*:registry)$/i.test(k), k);
    // npm refuses the same file as user and global config, so each one is its own empty file.
    const { userconfig, globalconfig } = { userconfig: seen.opts.env.npm_config_userconfig, globalconfig: seen.opts.env.npm_config_globalconfig };
    assert.notEqual(userconfig, globalconfig);
    assert.equal(readFileSync(userconfig, 'utf8'), '');
    assert.equal(readFileSync(globalconfig, 'utf8'), '');
  } finally {
    for (const [k, v] of [['npm_config_registry', saved.a], ['NPM_CONFIG_REGISTRY', saved.b], ['npm_config_@usezn:registry', saved.c]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

// Action sha pins: `uses: usezn/zn@<sha> # vX.Y.Z` in the docs and the example workflows.
const SHA_NOW = '16706dd973e6f523f9a6e87df1942ae1cf4814ce';
const SHA_OLD = '84f85b2ed5bd938d823bc2521d48044eddb2ad84';

test('an Action sha pin whose comment is the docs version passes, in Markdown and YAML', () => {
  const errs = run({
    ...GOOD,
    'docs/action.md': `uses: usezn/zn@${SHA_NOW} # v2.0.0\n`,
    'examples/workflow.yml': `      - uses: usezn/zn@${SHA_NOW} # v2.0.0\n`,
  });
  assert.deepEqual(errs, []);
});

test('an Action sha pin with a stale version comment fails, with its file and line', () => {
  const errs = run({
    ...GOOD,
    'examples/workflow.yml': `name: x\n      - uses: usezn/zn@${SHA_OLD} # v1.15.0\n`,
  });
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], new RegExp(`^examples/workflow\\.yml:2: pins usezn/zn@${SHA_OLD} # v1\\.15\\.0, public-facts\\.json says 2\\.0\\.0$`));
});

test('the same version pinned to two different shas fails', () => {
  const errs = run({
    ...GOOD,
    'docs/a.md': `uses: usezn/zn@${SHA_NOW} # v2.0.0\n`,
    'examples/b.yml': `uses: usezn/zn@${SHA_OLD} # v2.0.0\n`,
  });
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /usezn\/zn is pinned to v2\.0\.0 by 2 different commits: .*docs\/a\.md:1.*examples\/b\.yml:1/);
});

test('an Action sha pin in upper-case hex is checked like a lower-case one', () => {
  const stale = run({ ...GOOD, 'examples/workflow.yml': `uses: usezn/zn@${SHA_OLD.toUpperCase()} # v1.15.0\n` });
  assert.equal(stale.length, 1, stale.join('\n'));
  assert.match(stale[0], /^examples\/workflow\.yml:1: pins usezn\/zn@84F85B2ED5BD938D823BC2521D48044EDDB2AD84 # v1\.15\.0/);
  // The same commit written in both cases is one commit, not two.
  const same = run({
    ...GOOD,
    'docs/a.md': `uses: usezn/zn@${SHA_NOW} # v2.0.0\n`,
    'examples/b.yml': `uses: usezn/zn@${SHA_NOW.toUpperCase()} # v2.0.0\n`,
  });
  assert.deepEqual(same, []);
});

test('a sha pin in an excluded path or a non-checked file type is not checked', () => {
  const errs = run({
    ...GOOD,
    'pkg/test/x.yml': `uses: usezn/zn@${SHA_OLD} # v1.15.0\n`,
    'code.js': `// usezn/zn@${SHA_OLD} # v1.15.0\n`,
  });
  assert.deepEqual(errs, []);
});

// Rules the mutation review found without a test: the marketplace tag on a pre-release, every file of a text fact,
// the usezn/zn#vX.Y.Z pin, the Package Version window, and the entry point (main) with a fixture repository.
const RC_FACTS = { version: { value: '2.1.0-rc.1', files: [] }, docsVersion: { value: '2.0.0', files: [] } };
const rcRun = (readme) => check(RC_FACTS, ['README.md'], (f) => {
  if (f !== 'README.md') throw new Error('missing ' + f);
  return readme;
});

test('on a pre-release, the marketplace tag without pluginVersion is the last final release, not the candidate', () => {
  assert.deepEqual(rcRun('claude plugin marketplace add usezn/zn#plugin-v2.0.0\n'), []);
  assert.match(rcRun('claude plugin marketplace add usezn/zn#plugin-v2.1.0-rc.1\n').join('\n'), /names the ref "plugin-v2\.1\.0-rc\.1", which is not the plugin tag plugin-v2\.0\.0/);
});

test('a text fact is checked in every file it lists, not only the first', () => {
  const facts = { version: { value: '1.0.0', files: [] }, text: [{ id: 'agents', files: ['README.md', 'SECURITY.md'], must: ['Claude Code'] }] };
  const files = { 'README.md': 'Works with Claude Code.\n', 'SECURITY.md': 'Security policy.\n' };
  const errs = check(facts, Object.keys(files), (f) => {
    if (!(f in files)) throw new Error('missing ' + f);
    return files[f];
  });
  assert.deepEqual(errs, ['SECURITY.md: does not say "Claude Code" (agents)']);
});

test('a pin written as usezn/zn#vX.Y.Z in the docs is checked like the other pins', () => {
  const errs = run({ ...GOOD, 'README.md': GOOD['README.md'] + '\nnpm install github:usezn/zn#v1.9.0\n' });
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /^README\.md:\d+: pins usezn\/zn#v1\.9\.0, public-facts\.json says 2\.0\.0$/);
});

test('the Package Version of a status sample is found a few lines above the Rules Version line', () => {
  const doc = { 'docs/a.md': '```text\n  Package Version : 1.15.0\n  Scope : local\n  Mode : strict\n  Rules Version   : 2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)\n```\n' };
  assert.deepEqual(checkStatusSamples(['docs/a.md'], readFrom(doc), readAt), [
    'docs/a.md:5: the zn-gate status sample shows rules 2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4); zn-gate 1.15.0 has 2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)',
  ]);
});

// Entry point: the script run the way the workflow runs it, on a small git repository of fictitious files.
// npm is replaced by a stub on PATH, so the tests stay offline. POSIX shell stubs: skipped on Windows.
const SCRIPT = fileURLToPath(new URL('./check-public-facts.mjs', import.meta.url));
const ENTRY = { skip: process.platform === 'win32' };

/** A git repository holding the given files, committed; with tag, the commit also carries v1.15.0. */
function fixtureRepo(files, { tag = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zn-facts-repo-'));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'fixture');
  if (tag) git('tag', 'v1.15.0');
  return root;
}

/** Runs the script on a repository; the npm stub prints npmOutput, or fails when npmOutput is null. */
function runEntry(root, { ci = false, npmOutput = '["1.0.0"]' } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'zn-facts-npm-'));
  const npm = join(bin, 'npm');
  writeFileSync(npm, npmOutput === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\necho '${npmOutput}'\n`);
  chmodSync(npm, 0o755);
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
  for (const k of ['CI', 'GITHUB_ACTIONS', 'PLUGIN_PIN_PENDING']) delete env[k];
  if (ci) env.CI = 'true';
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8', env });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const EXAMPLES_FACTS = JSON.stringify({ version: { value: '1.0.0', files: [] }, examplesVersion: { value: '0.9.0', lastPublished: '0.9.0', files: [] } });
const CHANGELOG_TWO = '## [1.0.0] - 2026-01-02\n\n## [0.9.0] - 2025-12-01\n';

test('in CI an unreachable npm registry fails a lastPublished pin instead of trusting the changelog', ENTRY, () => {
  const root = fixtureRepo({ '.github/public-facts.json': EXAMPLES_FACTS, 'CHANGELOG.md': CHANGELOG_TWO, ...LIB });
  const ci = runEntry(root, { ci: true, npmOutput: null });
  assert.equal(ci.status, 1, ci.out);
  assert.match(ci.out, /could not be checked against npm \(registry unreachable\)/);
  // Outside CI the changelog is the offline fallback.
  assert.equal(runEntry(root, { npmOutput: null }).status, 0);
});

test('the entry point compares a status sample in the docs with the code', ENTRY, () => {
  const root = fixtureRepo({
    '.github/public-facts.json': JSON.stringify({ version: { value: '1.0.0', files: [] } }),
    ...LIB,
    'docs/a.md': 'Rules Version   : 2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)\n',
  });
  const r = runEntry(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /docs\/a\.md:1: the zn-gate status sample shows rules 2026-10-28\.1/);
});

test('the entry point fails a status sample that names a release when the clone has no release tags', ENTRY, () => {
  const root = fixtureRepo({
    '.github/public-facts.json': JSON.stringify({ version: { value: '1.15.0', files: [] } }),
    ...LIB,
    'docs/a.md': 'Package Version : 1.15.0\nRules Version   : 2026-11-11.2 (scrub 2026-11-11.1, audit 2026-11-06.4)\n',
  });
  const r = runEntry(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /this clone has no release tags/);
});

test('a JSON file that does not parse is reported by name, not only as a missing version', () => {
  const errs = run({ ...GOOD, 'pkg/package.json': '{"version": ' });
  assert.ok(errs.includes('pkg/package.json: not valid JSON'), errs.join('\n'));
});
