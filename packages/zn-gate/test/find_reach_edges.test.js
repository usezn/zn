'use strict';

// What zn takes a command for when it is given the names that a find prints, at the edges the tests of whole commands do not reach:
// another check refuses those commands first, so a wrong answer here would not be seen there. Only texts are read: nothing is run.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { commandKind, runsItsInput, printedGoesTo } = require('../lib/hooks/find-reach');

const effectOf = (command) => printedGoesTo(command)[0].effect;

test('a program that runs its input as shell code is told from one that does not', () => {
  for (const words of [['eval'], ['source', '/dev/stdin'], ['.', '/dev/stdin'], ['sudo', 'eval'], ['A=1', '.', 'x'], ['sh'], ['bash', '-s'], ['zsh', '-c', 'x']]) {
    assert.equal(runsItsInput(words), true, words.join(' '));
  }
  for (const words of [[], ['-x'], ['cat'], ['bash', 'build.sh'], ['evaluate'], ['A=1']]) assert.equal(runsItsInput(words), false, words.join(' '));
});

test('a filter that writes a file, or a program that zn cannot tell, counts as a change', () => {
  for (const words of [['sort', '-o', 'out'], ['sort', '--output=out'], ['uniq', 'in', 'out'], ['xxd', '-r', 'in', 'out'], ['less', 'notes'], ['more', 'notes'], ['sed', '-e', 's/a/b/', '-e', 'w out'],
    ['sed', '-i', 's/a/b/'], ['sort', '$OPTIONS']]) assert.equal(commandKind(words, 'text'), 'change', words.join(' '));
  for (const words of [['$TOOL'], ['./cat'], ['tools/head'], ['env']]) assert.equal(commandKind(words, 'text'), 'other', words.join(' '));
  for (const words of [['sort'], ['sort', '-r'], ['uniq', '-c'], ['less'], ['more'], ['xargs']]) assert.equal(commandKind(words, 'text'), 'list', words.join(' '));
});

test('wc and du with a list of files to open are not taken for programs that only show names', () => {
  assert.equal(commandKind(['wc', '--files0-from=-'], 'args'), 'other');
  assert.equal(commandKind(['du', '--files0-from=-'], 'args'), 'other');
});

test('names that a block, a process or a loop takes from a pipe count as changed', () => {
  for (const c of ['find . -type f | { cat; }', 'find . -type f | while read -r f; do rm "$f"; done', 'find . -type f | if true; then sh; fi', 'find . -type f > >(sh)', 'find . -type f | tee >(sh)', 'find . -type f | (sh)',
    'eval "$(find . -type f)"', 'rm $(find . -type f)', 'find . -type f | xargs rm', '{ find . -type f; } > list']) assert.equal(effectOf(c), 'change', c);
  for (const c of ['find . -type f', 'find . -type f | head -5', 'find . -type f | wc -l', 'echo $(find . -type f | wc -l)', 'for f in a; do find . -name "$f" | grep -c x; done']) assert.equal(effectOf(c), null, c);
  assert.equal(effectOf('cat $(find . -type f)'), 'read');
});

test('a text nested too deep to read counts as a change', () => {
  const deep = `${'('.repeat(60)}find . -type f${')'.repeat(60)}`;
  assert.deepEqual(printedGoesTo(deep).map((f) => [f.effect, f.words]), [['change', null]]);
});
