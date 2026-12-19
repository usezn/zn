'use strict';
/* Windows owner-only check: shared access-list vectors, the same file the Python port is tested with
   (packages/zn-gate-py/tests/test_winacl_parity.py). Pure functions only; no Windows call is made. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const winacl = require('../lib/vault/winacl');

const FILE = path.join(__dirname, 'fixtures', 'winacl_parity_cases.json');
const DOC = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const ME_PREFIX = /^S-1-5-21-(1111111111-2222222222-3333333333|4444444444-5555555555-6666666666)-\d+$/;

test('the vectors use only made-up SIDs and have unique ids', () => {
  const ids = new Set();
  for (const c of DOC.cases.concat(DOC.script_cases)) {
    assert.ok(!ids.has(c.id), 'duplicate id ' + c.id);
    ids.add(c.id);
    assert.match(c.user_sid, ME_PREFIX, c.id);
  }
  for (const c of DOC.cases) {
    for (const m of c.sddl.match(/S-1-5-21-[\d-]+/g) || []) assert.match(m, /^S-1-5-21-(1111111111-2222222222-3333333333|4444444444-5555555555-6666666666)-\d+$/, c.id);
  }
  assert.ok(DOC.cases.length >= 80);
});

for (const c of DOC.cases) {
  test('parse ' + c.id, () => {
    const p = winacl.parseSddl(c.sddl);
    assert.deepEqual({ owner: p.owner, has_dacl: p.hasDacl, flags: p.flags, aces: p.aces.map((a) => ({ type: a.type, flags: a.flags, sid: a.sid })) }, c.parse);
  });
  test('problems ' + c.id + (c.known_difference ? ' (known difference)' : ''), () => {
    const got = winacl.problems(c.sddl, c.user_sid, { dir: true });
    if (c.known_difference) {
      // This side differs on purpose; the test fails when that stops being true, so the entry gets removed.
      assert.equal(c.known_difference.side, 'node');
      assert.deepEqual(got, c.known_difference.node_problems);
      assert.notDeepEqual(got, c.problems);
      assert.ok(got.length < c.problems.length, 'the Node side must stay the permissive one here');
    } else {
      assert.deepEqual(got, c.problems);
    }
  });
}

test('a file check (no dir option) does not complain about inheritance', () => {
  for (const c of DOC.cases) {
    const got = winacl.problems(c.sddl, c.user_sid, {});
    const dirOnly = c.problems.filter((p) => !/^inherits permissions|^inherited entry/.test(p));
    if (!c.known_difference) assert.deepEqual(got, dirOnly, c.id);
  }
});

test('owner findings match the owner check of the Python port', () => {
  for (const c of DOC.cases) {
    if (c.known_difference || !c.parse.has_dacl || c.problems[0] === 'access list is malformed') continue;
    const got = winacl.problems(c.sddl, c.user_sid, { dir: true }).filter((p) => p.startsWith('owner is'));
    assert.deepEqual(got, c.owner_problems, c.id);
  }
});

for (const c of DOC.script_cases) {
  test('script ' + c.id, () => {
    assert.deepEqual(winacl.scriptEntriesRisk(c.entries, c.user_sid), c.expect);
  });
}
