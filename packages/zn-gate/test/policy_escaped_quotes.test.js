'use strict';

// Inline code between double quotes escapes its own quotes: python3 -c "print(open(\"a.txt\").read())". The files it names
// are judged as with single quotes. Static checks only: nothing here is run.

const { test } = require('node:test');
const assert = require('node:assert');
const { bashDenial } = require('../lib/hooks/policy');

const HOME = '/home/u';
const opts = { home: HOME, cwd: `${HOME}/proj`, env: { HOME } };
const E = '\\"';
const code = {
  python: (f) => `python3 -c "print(open(${E}${f}${E}).read())"`,
  node: (f) => `node -e "console.log(require(${E}fs${E}).readFileSync(${E}${f}${E}))"`,
  ruby: (f) => `ruby -e "puts File.read(${E}${f}${E})"`,
  behind: (f) => `env python3 -c "print(open(${E}${f}${E}).read())"`,
};

for (const [name, line] of Object.entries(code)) {
  test(`${name}: a protected file between escaped quotes is refused`, () => {
    for (const f of ['.env', 'app/.env', `${HOME}/.aws/credentials`, `${HOME}/.zn/config.json`]) {
      assert.ok(bashDenial(line(f), opts), line(f));
    }
  });
  test(`${name}: an ordinary file between escaped quotes is allowed`, () => {
    for (const f of ['a.txt', 'package.json', '.env.example', 'src/a.py']) {
      assert.strictEqual(bashDenial(line(f), opts), null, line(f));
    }
  });
}

test('escaped quotes in ordinary commands are allowed', () => {
  for (const c of [
    `git commit -m "say ${E}hello${E} in the greeting"`,
    `git commit -m "docs: explain ${E}.env${E} files"`,
    `echo "a ${E}quoted${E} word" > notes.txt`,
    `node -e "console.log(${E}hello${E})"`,
  ]) assert.strictEqual(bashDenial(c, opts), null, c);
});
