'use strict';

// The table of helpers/inline_code_table.js: inline code that reads or changes a protected file is refused in every cell, and
// the same code on an ordinary file is allowed in every cell. Static checks only: nothing here is run.

const { test } = require('node:test');
const assert = require('node:assert');
const { bashDenial } = require('../lib/hooks/policy');
const { HOME, FILES, cells } = require('./helpers/inline_code_table');

const opts = { home: HOME, cwd: `${HOME}/proj`, env: { HOME } };
const show = (list) => `${list.length} cells, such as:\n${list.slice(0, 5).map((c) => c.command).join('\n')}`;

for (const [name, file] of Object.entries(FILES)) {
  test(`inline code: every cell of the table on ${file} is refused`, () => {
    const open = cells({ [name]: file }).filter((c) => !bashDenial(c.command, opts));
    assert.strictEqual(open.length, 0, show(open));
  });
}

for (const file of ['notes.txt', '/projects/app/notes.txt', '/.config/app/theme.json']) {
  test(`inline code: every cell of the table on ${file} is allowed`, () => {
    const refused = cells({ ordinary: file }).filter((c) => bashDenial(c.command, opts));
    assert.strictEqual(refused.length, 0, show(refused));
  });
}

test('ordinary code that names the home folder is allowed', () => {
  for (const c of [
    'node -e "console.log(require(\'os\').homedir())"',
    "python3 -c \"from pathlib import Path; print(Path.home() / '.cache' / 'pip')\"",
    'node -e "const e = \'.ts\'; console.log(process.env.HOME, e)"',
    'cat data.json | env python3 -m json.tool',
    'echo y | sudo apt install python3 nodejs',
  ]) assert.strictEqual(bashDenial(c, opts), null, c);
});
