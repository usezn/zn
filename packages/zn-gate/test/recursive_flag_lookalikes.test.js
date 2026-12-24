'use strict';

// U+017F (long s) folds to s under Unicode case rules, so a recursive switch spelled with it still counts as
// recursive. The same cases run in Python (packages/zn-gate-py/tests/test_cmd_flags_any_case.py). Static text only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCommand } = require('../lib/client');
const { cases } = require('./fixtures/recursive_flag_lookalikes.json');

for (const c of cases) {
  test(`${c.verdict}: ${JSON.stringify(c.command)}`, () => {
    assert.equal(checkCommand(c.command).verdict, c.verdict);
  });
}
