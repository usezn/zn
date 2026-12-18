'use strict';
// Keeps the editor pages in docs/editors/ alike: the pages for the MCP-server editors share one
// list of second-level sections, in one order, with only the editor name changing. A section that
// one page has and the others do not must be listed in EXTRA_SECTIONS below, so a renamed,
// missing or moved section fails here. Also checks that every editor page is linked from
// docs/editors/README.md. Read only: no page is changed.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const repo = path.resolve(__dirname, '..', '..', '..');
const editorsDir = path.join(repo, 'docs', 'editors');
const readmePath = path.join(editorsDir, 'README.md');

// Page file -> the editor name used in its section titles.
const EDITORS = {
  'cline.md': 'Cline',
  'continue.md': 'Continue',
  'cursor.md': 'Cursor',
  'jetbrains.md': 'JetBrains AI Assistant',
  'vscode.md': 'VS Code',
  'windsurf.md': 'Windsurf',
  'zed.md': 'Zed',
};

const SHARED_SECTIONS = [
  'Install (no coding needed)',
  'What zn-gate protects in <editor>, and what it does not',
  'Technical reference',
  'Verify',
  'Uninstall',
  'Troubleshooting',
  '<editor> documentation',
];

// Sections that only some pages have today. They are left out before the comparison.
const EXTRA_SECTIONS = {
  'cline.md': ['Before you start'],
  'continue.md': ['Where next'],
  'cursor.md': ['At a glance', 'Known limits'],
  'jetbrains.md': ['Keep reading'],
  'vscode.md': ['Questions people ask', 'Related pages'],
  'windsurf.md': ['Related pages'],
  'zed.md': ['See also'],
};

// Pages checked only for the README link: antigravity.md has one more install section, and
// remove-by-hand.md is not a page about one editor.
const LINK_ONLY = ['antigravity.md', 'remove-by-hand.md'];

const present = fs.existsSync(readmePath) &&
  [...Object.keys(EDITORS), ...LINK_ONLY].every((f) => fs.existsSync(path.join(editorsDir, f)));
const skip = !present && 'repository docs not in this checkout';

function read(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
}

function stripFences(md) {
  const out = [];
  let fence = null;
  for (const line of md.split('\n')) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (m) {
      if (!fence) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
      continue;
    }
    if (!fence) out.push(line);
  }
  return out.join('\n');
}

function h2Titles(md) {
  return [...stripFences(md).matchAll(/^## +(.+?)\s*#*\s*$/gm)].map((m) => m[1]);
}

function withPlaceholder(title, name) {
  return title.split(name).join('<editor>');
}

for (const [file, name] of Object.entries(EDITORS)) {
  test(`docs/editors/${file} has the shared sections in the shared order`, { skip }, () => {
    const titles = h2Titles(read(path.join(editorsDir, file)));
    const extras = EXTRA_SECTIONS[file] || [];
    for (const extra of extras) {
      assert.ok(titles.includes(extra), `${file}: listed extra section "${extra}" is not on the page; remove it from EXTRA_SECTIONS`);
    }
    const shared = titles.filter((t) => !extras.includes(t)).map((t) => withPlaceholder(t, name));
    assert.deepStrictEqual(shared, SHARED_SECTIONS, `${file}: sections differ from the other editor pages`);
  });
}

test('every editor page is linked from docs/editors/README.md', { skip }, () => {
  const readme = stripFences(read(readmePath));
  const targets = new Set();
  for (const m of readme.matchAll(/\]\(\s*(?:\.\/)?([^)#\s]+)(?:#[^)\s]*)?\s*\)/g)) targets.add(m[1]);
  const missing = [...Object.keys(EDITORS), ...LINK_ONLY].filter((f) => !targets.has(f));
  assert.deepStrictEqual(missing, [], 'pages not linked from docs/editors/README.md');
});

test('the heading helpers ignore fenced code and swap the editor name', () => {
  const md = '# Page\n\n## Verify\n\n```md\n## Not a heading\n```\n\n## Zed documentation\n';
  assert.deepStrictEqual(h2Titles(md), ['Verify', 'Zed documentation']);
  assert.strictEqual(withPlaceholder('Zed documentation', 'Zed'), '<editor> documentation');
});
