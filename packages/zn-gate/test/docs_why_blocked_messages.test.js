'use strict';

// docs/why-was-this-blocked.md lists the start of each block message it explains
// ("Message starts: `...`"). Every listed start must still exist in the code, so a
// reworded or removed message cannot leave a dead entry in the page.
// The check goes from the page to the code; the other direction is covered by the
// troubleshooting guide.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const pageFile = path.join(root, '..', '..', 'docs', 'why-was-this-blocked.md');

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/** The code as one text, with strings that are joined by + put together and escaped quotes unescaped. */
function codeText() {
  const all = sourceFiles(path.join(root, 'lib')).map(read).join('\n');
  return all.replace(/['"`]\s*\+\s*['"`]/g, '').replace(/\\(['"`])/g, '$1').replace(/\s+/g, ' ');
}

function listedStarts(page) {
  const starts = [];
  for (const line of page.split('\n')) {
    const m = /^- \*\*Message starts:\*\* ((?:`[^`]+`(?:, | and )?)+)/.exec(line);
    if (!m) continue;
    for (const span of m[1].matchAll(/`([^`]+)`/g)) starts.push(span[1]);
  }
  return starts;
}

test('the page lists message starts', (t) => {
  if (!fs.existsSync(pageFile)) { t.skip('docs/why-was-this-blocked.md is not part of this checkout'); return; }
  assert.ok(listedStarts(read(pageFile)).length >= 20, 'found fewer than 20 listed message starts: has the page changed shape?');
});

test('every message start listed in docs/why-was-this-blocked.md exists in the code', (t) => {
  if (!fs.existsSync(pageFile)) { t.skip('docs/why-was-this-blocked.md is not part of this checkout'); return; }
  const code = codeText();
  const missing = listedStarts(read(pageFile)).filter((s) => !code.includes(s));
  assert.deepEqual(missing, [], 'docs/why-was-this-blocked.md lists message starts that no longer appear in the code. Update the page to the new wording, or remove the entry:\n  ' + missing.join('\n  '));
});
