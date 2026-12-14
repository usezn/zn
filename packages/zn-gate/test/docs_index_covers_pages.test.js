'use strict';
// Every Markdown page under docs/, the editors/ and examples/ folders included, can be found from
// the docs index (docs/README.md): it is linked from the index, or from the README.md of a folder
// that the index links (such as docs/editors/README.md), or it is on the short list below of pages
// that are left out on purpose, each with its reason.
//
// docs_index_complete.test.js checks the same rule; this file adds the cases it leaves out: the
// failure names the folder of each missing page, the left-out list is checked for a reason next to
// each name, and the way links are read is pinned down on small pages in a temporary directory.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const docsDir = path.resolve(__dirname, '..', '..', '..', 'docs');

// Pages left out of the docs index on purpose, as [path relative to docs/, reason].
// Example of an entry:
//   ['drafts/notes.md', 'working notes, not meant for readers'],
// Today every page is linked, so the list is empty.
const LEFT_OUT = [];

function markdownFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...markdownFiles(p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// Removes fenced code blocks and inline code, so a link written as a code sample does not count.
function withoutCode(md) {
  return md.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').replace(/`[^`\n]*`/g, '');
}

// The local Markdown pages a file links, as absolute paths (inline links and reference definitions).
function localLinks(file) {
  const text = withoutCode(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  const out = [];
  const patterns = [
    /\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
    /^\s{0,3}\[[^\]\n]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/gm,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(text))) {
      let target = m[1];
      if (target.startsWith('#') || target.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      target = target.split('#')[0].split('?')[0];
      if (!target.endsWith('.md')) continue;
      try { target = decodeURIComponent(target); } catch { /* keep the target as written */ }
      out.push(path.resolve(path.dirname(file), target));
    }
  }
  return out;
}

// Pages of dir (relative, with / separators, sorted) that the index of dir does not reach.
function notReached(dir) {
  const root = path.resolve(dir);
  const inside = (f) => {
    const rel = path.relative(root, f);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const index = path.join(root, 'README.md');
  const reached = new Set([index]);
  const linkedFrom = (file) => localLinks(file).filter((t) => inside(t) && fs.existsSync(t));
  for (const t of linkedFrom(index)) {
    reached.add(t);
    if (path.basename(t) === 'README.md') for (const u of linkedFrom(t)) reached.add(u);
  }
  return markdownFiles(root)
    .filter((f) => !reached.has(f))
    .map((f) => path.relative(root, f).split(path.sep).join('/'))
    .sort();
}

function withTempDocs(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-covers-'));
  try {
    for (const [name, body] of Object.entries(files)) {
      const p = path.join(dir, ...name.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the docs index exists and the editors and examples folders hold pages to check', () => {
  assert.ok(fs.existsSync(path.join(docsDir, 'README.md')), 'docs/README.md is missing');
  const pages = markdownFiles(docsDir).map((f) => path.relative(docsDir, f).split(path.sep).join('/'));
  for (const folder of ['editors', 'examples']) {
    assert.ok(pages.some((p) => p.startsWith(folder + '/') && p !== folder + '/README.md'),
      'no page found under docs/' + folder + '/: the walk of docs/ is broken');
  }
});

test('every page under docs/, editors/ and examples/ included, is linked from the docs index or left out with a reason', () => {
  const leftOut = new Set(LEFT_OUT.map(([p]) => p));
  const missing = notReached(docsDir).filter((p) => !leftOut.has(p));
  const byFolder = {};
  for (const p of missing) {
    const folder = p.includes('/') ? 'docs/' + p.slice(0, p.lastIndexOf('/')) : 'docs';
    (byFolder[folder] = byFolder[folder] || []).push(p);
  }
  assert.deepStrictEqual(byFolder, {},
    'pages not linked from docs/README.md (or from the README.md of their folder): '
    + Object.entries(byFolder).map(([f, ps]) => f + ': ' + ps.join(', ')).join('; ')
    + '. Add a link, or add the page to LEFT_OUT with the reason.');
});

test('every left-out page has a reason next to its name, exists, is listed once and is still unlinked', () => {
  const seen = new Set();
  const unlinked = new Set(notReached(docsDir));
  for (const entry of LEFT_OUT) {
    assert.ok(Array.isArray(entry) && entry.length === 2, 'each entry is [page, reason]: ' + JSON.stringify(entry));
    const [page, reason] = entry;
    assert.equal(typeof reason, 'string', page + ' needs a reason');
    assert.ok(reason.trim().length > 0, page + ' needs a reason');
    assert.ok(!seen.has(page), page + ' is listed twice');
    seen.add(page);
    assert.ok(fs.existsSync(path.join(docsDir, page)), page + ' is listed but does not exist');
    assert.ok(unlinked.has(page), page + ' is linked from the docs index now: remove it from LEFT_OUT');
  }
});

test('reference links, angle brackets, titles, anchors, queries and encoded names count as links', () => {
  const index = [
    '# Docs',
    '',
    '- [A][a]',
    '- [B](<b.md>)',
    '- [C](c.md "C title")',
    '- [D](d.md#a-section)',
    '- [E](e.md?plain=1)',
    '- [F](f%20page.md)',
    '- [G](./editors/../g.md)',
    '',
    '[a]: a.md',
    '',
  ].join('\n');
  const files = { 'README.md': index };
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f page', 'g']) files[n + '.md'] = '# ' + n + '\n';
  withTempDocs(files, (dir) => assert.deepStrictEqual(notReached(dir), []));
});

test('links in code samples, web links, absolute paths, folder links and missing files do not count', () => {
  withTempDocs({
    'README.md': [
      '# Docs',
      '',
      '~~~',
      '[A](a.md)',
      '~~~',
      '',
      'Inline sample: `[B](b.md)`.',
      '',
      '- [C](https://example.com/c.md)',
      '- [D](/d.md)',
      '- [Examples](examples/)',
      '- [Gone](gone.md)',
      '- [Top of page](#docs)',
      '',
    ].join('\n'),
    'a.md': '# A\n',
    'b.md': '# B\n',
    'c.md': '# C\n',
    'd.md': '# D\n',
    'examples/README.md': '# Examples\n\n[E](e.md)\n',
    'examples/e.md': '# E\n',
  }, (dir) => {
    assert.deepStrictEqual(notReached(dir), ['a.md', 'b.md', 'c.md', 'd.md', 'examples/README.md', 'examples/e.md']);
  });
});

test('pages in editors/ and examples/ count when their folder README.md is linked from the index', () => {
  withTempDocs({
    'README.md': '# Docs\n\n- [Editors](editors/README.md)\n- [One example](examples/one.md)\n',
    'editors/README.md': '# Editors\n\n- [Zed](zed.md)\n',
    'editors/zed.md': '# Zed\n',
    'editors/vim.md': '# Vim\n',
    'examples/README.md': '# Examples\n\n- [Two](two.md)\n',
    'examples/one.md': '# One\n\n[Three](three.md)\n',
    'examples/two.md': '# Two\n',
    'examples/three.md': '# Three\n',
  }, (dir) => {
    // vim.md is linked from nowhere; examples/README.md is not linked, so two.md is not reached
    // through it; three.md is linked only from a normal page.
    assert.deepStrictEqual(notReached(dir),
      ['editors/vim.md', 'examples/README.md', 'examples/three.md', 'examples/two.md']);
  });
});

test('Windows line endings in the index read the same as Unix ones', () => {
  withTempDocs({
    'README.md': '# Docs\r\n\r\n[a]: a.md\r\n\r\n- [B](b.md)\r\n',
    'a.md': '# A\n',
    'b.md': '# B\n',
  }, (dir) => assert.deepStrictEqual(notReached(dir), []));
});
