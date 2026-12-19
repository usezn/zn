'use strict';

process.env.ZN_STATS = 'off';

// A delete whose path comes from a for-loop variable over a literal list is checked once for each word of the list.
// Only example paths. Nothing is run: only the text is checked.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const verdict = (cmd) => checkCommand(cmd).verdict;

const BLOCK = [
  'for d in /etc other; do rm -rf "$d"; done',
  'for d in /etc other; do rm -rf $d; done',
  'for d in /etc other; do rm -rf ${d}; done',
  'for d in other /etc; do rm -rf "${d}"; done',
  'for d in /etc; do rm -r -f $d; done',
  'for d in /etc other\ndo\n  rm -rf "$d"\ndone',
  'for d in /etc other; do echo $d; rm -rf "$d"; done',
  'for d in /etc other; do rm -rf -- "$d"; done',
  'for d in "/etc" other; do rm -rf "$d"; done',
  'for d in /etc other; do rm -rf "$d/"; done',
  'for d in /etc; do rm -rf "$d"/*; done',
  'for d in /etc; do (rm -rf "$d"); done',
  'for d in /etc; do sh -c "rm -rf $d"; done',
  'for d in ~ x; do rm -rf "$d"; done',
  'for d in etc usr; do rm -rf /$d; done',
  'for d in /etc other; do rm -rf "$d"; done; echo done',
  'for a in x y; do for b in /etc z; do rm -rf $b; done; done',
  'for a in x y; do for b in /etc z; do rm -rf "$a" "$b"; done; done',
  'for d in /etc other; do if true; then rm -rf "$d"; fi; done',
  'for d in x /etc; do while true; do rm -rf "$d"; done; done',
  'for d in /etc $(ls); do rm -rf "$d"; done',
  'for d in x; do for d in /etc; do rm -rf "$d"; done; done',
  'select d in /etc other; do rm -rf "$d"; done',
];

test('a protected folder in a literal for-loop list is blocked in the body', () => {
  for (const c of BLOCK) assert.equal(verdict(c), 'block', JSON.stringify(c));
});

test('harmless loops and look-alikes stay allowed', () => {
  for (const c of [
    'for d in a b; do rm -rf $d; done',
    'for d in other more; do rm -rf "$d"; done',
    'for d in /tmp/zn-example/a /tmp/zn-example/b; do rm -rf "$d"; done',
    'for d in /etc other; do echo "$d"; done',
    'for d in /etc other; do rm -rf "${d}x"; done',
    'for d in /etc other; do rm -rf "x$d"; done',
    'for d in /etc other; do rm -rf "$dd"; done',
    'for d in $(ls); do rm -rf "$d"; done',
    'for d in /home/*; do rm -rf "$d"; done',
    'for d in a b; do for e in c d; do rm -rf "$d/$e"; done; done',
    'for d in a b; do rm -rf build/$d; done',
  ]) assert.equal(verdict(c), 'allow', JSON.stringify(c));
});

// The distinct words one loop list may hold (one less than the values a loop variable may hold: it may also keep the
// value it had before the loop). Written out so the same file runs on older trees as a control.
const LOOP_WORDS_MAX = 255;
const words = (n, p = 'w') => Array.from({ length: n }, (_, i) => `${p}${i}`).join(' ');
const paths = (n) => Array.from({ length: n }, (_, i) => `/tmp/zn-example/d${i}`).join(' ');

test('the loop caps are the ones these tests are written for', () => {
  const sv = require('../lib/shell-vars');
  assert.equal(sv.MAX_LOOP_ALTERNATIVES, LOOP_WORDS_MAX + 1);
  assert.equal(sv.MAX_LOOP_READINGS, 256);
});

test('a long list of harmless words with a harmless body is allowed, up to the cap', () => {
  for (const n of [15, 16, 17, 40, 100, LOOP_WORDS_MAX]) {
    for (const body of ['echo "$d"', 'rm -rf "build/$d"', 'cat "$d" | wc -l', 'rm -rf "$d"']) {
      const c = `for d in ${words(n)}; do ${body}; done`;
      assert.equal(verdict(c), 'allow', `${n} words: ${body}`);
    }
    assert.equal(verdict(`for d in ${paths(n)}; do rm -rf "$d"; done`), 'allow', `${n} example paths`);
  }
  // Repeated words count once.
  assert.equal(verdict(`for d in ${Array.from({ length: 600 }, (_, i) => 'w' + (i % 10)).join(' ')}; do echo "$d"; done`), 'allow');
});

test('two nested loops of harmless words are allowed up to the readings cap', () => {
  for (const n of [8, 15]) {
    for (const body of ['echo "$a/$b"', 'rm -rf "build/$a/$b"', 'echo "$a"; echo "$b"']) {
      const c = `for a in ${words(n, 'a')}; do for b in ${words(n, 'b')}; do ${body}; done; done`;
      assert.equal(verdict(c), 'allow', `${n}x${n}: ${body}`);
    }
  }
  // Each variable in a command of its own never combines: 40 x 40 stays allowed.
  assert.equal(verdict(`for a in ${words(40, 'a')}; do for b in ${words(40, 'b')}; do echo "$a"; echo "$b"; done; done`), 'allow');
});

test('every word of a long list is still checked: one protected folder among harmless words is blocked', () => {
  const many = words(200);
  for (const c of [
    `for d in /etc ${many}; do rm -rf "$d"; done`,
    `for d in ${words(100)} /etc ${words(99, 'v')}; do rm -rf "$d"; done`,
    `for d in ${many} /etc; do rm -rf "$d"; done`,
    `for d in ${words(LOOP_WORDS_MAX - 1)} /etc; do rm -rf "$d"; done`,
    `for d in ${many} ~; do rm -rf "$d"; done`,
    `for d in ${many} etc; do rm -rf /$d; done`,
    `for d in ${paths(100)} /etc; do rm -rf "$d"; done`,
    `for a in ${words(8, 'a')}; do for b in ${words(7, 'b')} /etc; do rm -rf "$b"; done; done`,
    `for a in ${words(15, 'a')} /; do for b in ${words(14, 'b')} etc; do rm -rf "$a$b"; done; done`,
  ]) assert.equal(verdict(c), 'block', c.slice(0, 80));
});

test('past the caps the line is refused, not guessed at', () => {
  for (const c of [
    `for d in ${words(LOOP_WORDS_MAX + 1)}; do echo "$d"; done`,
    `for d in ${words(LOOP_WORDS_MAX + 1)}; do rm -rf "$d"; done`,
    `for d in ${words(300)} /etc; do rm -rf "$d"; done`,
    `for a in ${words(16, 'a')}; do for b in ${words(16, 'b')}; do echo "$a/$b"; done; done`,
  ]) assert.equal(checkCommand(c).rule, 'destructive:too_many_commands', c.slice(0, 80));
});
