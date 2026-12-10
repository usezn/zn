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

test('a list of more literals than can be tracked is refused, not guessed at', () => {
  const names = Array.from({ length: 40 }, (_, i) => `/tmp/zn-example/d${i}`).join(' ');
  assert.equal(verdict(`for d in ${names}; do rm -rf "$d"; done`), 'block');
  assert.equal(verdict(`for d in ${names} /etc; do rm -rf "$d"; done`), 'block');
});
