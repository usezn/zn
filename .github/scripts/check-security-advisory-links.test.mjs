// Tests of check-security-advisory-links.mjs. Run: node --test .github/scripts/check-security-advisory-links.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { anchorsOf, checkLinks, decodeReferences, slugOf } from './check-security-advisory-links.mjs';

const ADVISORY = [
  '# SEC-1: Title `code` & more!',
  '',
  '## Fix',
  '',
  '```md',
  '## Not a heading',
  '```',
  '',
  '## Fix',
  '',
].join('\n');

/* Runs checkLinks on a SECURITY.md text with the given repository files (path -> text). */
function run(security, files = { 'docs/advisories/SEC-1.md': ADVISORY }) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'advlinks-'));
  for (const name of Object.keys(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), files[name]);
  }
  const read = (rel) => {
    const p = path.join(dir, rel);
    return fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null;
  };
  return checkLinks(security, { read });
}

test('heading slugs follow GitHub: code marks and punctuation go, spaces become hyphens', () => {
  assert.equal(slugOf('SEC-1: Title `code` & more!'), 'sec-1-title-code--more');
  assert.equal(slugOf('Fix [the link](https://example.com) now'), 'fix-the-link-now');
});

test('repeated headings get -1, -2 suffixes and code blocks have no headings', () => {
  const a = anchorsOf(ADVISORY);
  assert.ok(a.has('fix'));
  assert.ok(a.has('fix-1'));
  assert.ok(!a.has('not-a-heading'));
});

test('links to existing files and existing anchors pass', () => {
  const r = run([
    '[a](docs/advisories/SEC-1.md)',
    '[b](./docs/advisories/SEC-1.md#fix-1)',
    '[c](docs/advisories/SEC-1.md#sec-1-title-code--more)',
    '[d](https://github.com/example/repo/blob/main/docs/advisories/SEC-1.md#fix)',
  ].join('\n'));
  assert.equal(r.links, 4);
  assert.deepEqual(r.problems, []);
});

test('a missing file and a missing anchor are reported with their line', () => {
  const r = run('intro\n[gone](docs/advisories/SEC-9.md)\n[bad](docs/advisories/SEC-1.md#nope)\n');
  assert.deepEqual(r.problems.map((p) => p.line), [2, 3]);
  assert.match(r.problems[0].reason, /no file docs\/advisories\/SEC-9\.md/);
  assert.match(r.problems[1].reason, /#nope/);
});

test('reference definitions and blob links are checked too', () => {
  const r = run('[ref]: docs/advisories/SEC-9.md\n[ok]: docs/advisories/SEC-1.md\n[x](https://github.com/example/repo/blob/main/docs/advisories/SEC-8.md)\n');
  assert.equal(r.links, 3);
  assert.deepEqual(r.problems.map((p) => p.line), [1, 3]);
});

test('other links, same-page anchors and links inside code blocks are ignored', () => {
  const r = run([
    '[other](docs/team.md)',
    '[ext](https://example.com/docs/advisories/SEC-9.md)',
    '[same](#reporting)',
    '```md',
    '[code](docs/advisories/SEC-9.md)',
    '```',
  ].join('\n'));
  assert.equal(r.links, 0);
  assert.deepEqual(r.problems, []);
});

test('an encoded target is decoded before the file lookup', () => {
  const r = run('[a](docs/advisories/SEC%2D1.md)', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.deepEqual(r.problems, []);
});

test('a target written with character references is judged as the browser reads it', () => {
  for (const href of ['docs&#47;advisories/NONE.md', 'docs&#x2F;advisories/NONE.md', 'docs&#47advisories/NONE.md', 'docs&sol;advisories/NONE.md', '&#100;ocs/advisories/NONE.md',
    'docs/advi&Tab;sories/NONE.md', 'docs\\advisories/NONE.md', 'docs/advisories/SEC-1.md&#35;none', 'https&colon;//github.com/example/repo/blob/main/docs&#47;advisories/NONE.md']) {
    for (const text of [`<a href="${href}">x</a>`, `<a href=${href}>x</a>`, `[x](${href})`]) assert.equal(run(text).problems.length, 1, text);
  }
  for (const text of ['<a href="docs&#47;advisories&#x2f;SEC-1.md&num;fix">x</a>', '<a href="https://example.com/?a=1&amp;b=2&c=3">x</a>', '[x](https://example.com/?a=1&b=2)']) {
    assert.deepEqual(run(text).problems, [], text);
  }
});

test('a character reference this check does not know is a problem, not a silent pass', () => {
  for (const href of ['docs&slash;advisories/NONE.md', 'docs&#0;advisories/NONE.md', 'docs&#x110000;x', 'docs&#xD800;x']) {
    assert.match(run(`<a href="${href}">x</a>`).problems[0].reason, /character reference/, href);
  }
  assert.equal(decodeReferences('a&#47;b&amp;#47;c'), 'a/b&#47;c');
});

test('an HTML anchor to an advisory is checked like an inline link', () => {
  const r = run('<a href="docs/advisories/SEC-1.md">x</a>\n<a href="docs/advisories/SEC-9.md">y</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.deepEqual(r.problems.map((p) => [p.line, p.target]), [[2, 'docs/advisories/SEC-9.md']]);
});

test('the command fails on a missing or empty SECURITY.md, a broken link and a large file', () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-security-advisory-links.mjs');
  const d = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'advlinks-'));
  const sec = path.join(d, 'SECURITY.md');
  const run1 = () => spawnSync(process.execPath, [script, sec], { encoding: 'utf8' });
  try {
    fs.mkdirSync(path.join(d, 'docs', 'advisories'), { recursive: true });
    fs.writeFileSync(path.join(d, 'docs', 'advisories', 'SEC-1.md'), ADVISORY);
    const missing = run1();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /ENOENT/);
    fs.writeFileSync(sec, '  \n\n');
    const empty = run1();
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /is empty, so no advisory links were checked/);
    fs.writeFileSync(sec, '[a](docs/advisories/SEC-1.md)\n[b](docs/advisories/SEC-9.md)\n');
    const broken = run1();
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /:2: link "docs\/advisories\/SEC-9\.md" is broken: no file/);
    fs.writeFileSync(sec, `${'[ok](docs/advisories/SEC-1.md)\n'.repeat(5000)}[bad](docs/advisories/SEC-1.md#nope)\n`);
    const large = run1();
    assert.equal(large.status, 1);
    assert.match(large.stderr, /:5001: link "docs\/advisories\/SEC-1\.md#nope" is broken: no heading/);
    fs.writeFileSync(sec, '[a](docs/advisories/SEC-1.md)\n');
    assert.equal(run1().status, 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('an unquoted HTML anchor href is checked like a quoted one', () => {
  const wrong = run('<a href=docs/advisories/SEC-9.md>x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.deepEqual(wrong.problems.map((p) => [p.line, p.target]), [[1, 'docs/advisories/SEC-9.md']]);
  const right = run('<a href=docs/advisories/SEC-1.md>x</a>\n<a href=https://github.com/example/repo/blob/main/docs/advisories/SEC-1.md#fix-1>y</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(right.links, 2);
  assert.deepEqual(right.problems, []);
});

test('a bare href ends at whitespace or >, in any letter case, on a line that mixes quote styles', () => {
  const r = run('<A HREF=docs/advisories/SEC-1.md#nope >a</A> <a href="docs/advisories/SEC-1.md#fix">b</a> <a href=\'docs/advisories/SEC-9.md\'>c</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(r.links, 3);
  assert.deepEqual(r.problems.map((p) => [p.line, p.target]), [[1, 'docs/advisories/SEC-1.md#nope'], [1, 'docs/advisories/SEC-9.md']]);
});

test('an href value that cannot be read is a problem, not a silent pass', () => {
  const r = run('<a href="docs/advisories/SEC-1.md>x</a>\n<a href=>y</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.deepEqual(r.problems.map((p) => p.line), [1, 2]);
  assert.match(r.problems[0].reason, /href value cannot be read/);
  assert.match(r.problems[1].reason, /href value cannot be read/);
});

test('a multi-line anchor with a wrong link is reported on the line where the tag starts', () => {
  const r = run('<a\n  href="docs/advisories/SEC-9.md">x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.deepEqual(r.problems.map((p) => [p.line, p.target]), [[1, 'docs/advisories/SEC-9.md']]);
});

test('a multi-line anchor with the right link passes', () => {
  const r = run('<a\n  href="docs/advisories/SEC-1.md#fix">x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(r.links, 1);
  assert.deepEqual(r.problems, []);
});

test('a data-href attribute is not an href: a wrong data-href next to a right href passes', () => {
  const r = run('<a data-href="docs/advisories/SEC-9.md" href="docs/advisories/SEC-1.md">x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(r.links, 1);
  assert.deepEqual(r.problems, []);
});

test('href= text inside another attribute value is not an href', () => {
  const r = run('<a title="href=\'docs/advisories/SEC-9.md\'">x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(r.links, 0);
  assert.deepEqual(r.problems, []);
});

test('only the first href attribute of a tag counts, as in HTML', () => {
  const r = run('<a href=docs/advisories/SEC-1.md href="docs/advisories/SEC-9.md">x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(r.links, 1);
  assert.deepEqual(r.problems, []);
});

test('a > inside a quoted attribute value does not end the tag', () => {
  const r = run('<a title="a > b" href="docs/advisories/SEC-9.md">x</a>\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.deepEqual(r.problems.map((p) => [p.line, p.target]), [[1, 'docs/advisories/SEC-9.md']]);
});

test('an anchor tag that never reaches its closing > is a reported problem', () => {
  const r = run('<a href="docs/advisories/SEC-1.md"\n', { 'docs/advisories/SEC-1.md': ADVISORY });
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].line, 1);
  assert.match(r.problems[0].reason, /closing >/);
});

test('a very long unclosed tag is reported quickly', () => {
  const t0 = Date.now();
  const r1 = run('<a title="' + 'a '.repeat(200000));
  const r2 = run('<a href=' + 'x'.repeat(200000));
  assert.ok(Date.now() - t0 < 3000, 'took ' + (Date.now() - t0) + ' ms');
  assert.equal(r1.problems.length, 1);
  assert.match(r1.problems[0].reason, /closing >/);
  assert.equal(r2.problems.length, 1);
  assert.match(r2.problems[0].reason, /closing >/);
});
