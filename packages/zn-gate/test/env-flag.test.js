'use strict';
/*
 * envFlag cases not covered by env_flag_values.test.js: "false", an odd long value with the exact
 * warning text, spellings close to "1", and a stderr that throws. Each test sets a fake value on a
 * test-only variable name, captures stderr and restores everything afterwards.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { envFlag, _warned } = require('../lib/env-flag');

const NAME = 'ZN_TEST_ENV_FLAG_EXTRA';

function clearWarned() {
  for (const k of [..._warned]) if (k.startsWith(NAME + '\0')) _warned.delete(k);
}

function withEnv(t, value, write) {
  const savedEnv = process.env[NAME];
  const savedErr = process.stderr.write;
  const savedOut = process.stdout.write;
  const writes = [];
  const outWrites = [];
  process.stderr.write = write || ((chunk) => { writes.push(String(chunk)); return true; });
  process.stdout.write = (chunk) => { outWrites.push(String(chunk)); return true; };
  if (value === undefined) delete process.env[NAME];
  else process.env[NAME] = value;
  clearWarned();
  t.after(() => {
    process.stderr.write = savedErr;
    process.stdout.write = savedOut;
    if (savedEnv === undefined) delete process.env[NAME];
    else process.env[NAME] = savedEnv;
    clearWarned();
  });
  return { writes, outWrites };
}

test("'false' is off and warns once", (t) => {
  const { writes, outWrites } = withEnv(t, 'false');
  assert.equal(envFlag(NAME), false);
  assert.equal(envFlag(NAME), false);
  assert.deepEqual(writes, [`zn_gate: ${NAME} is set to 'false', but only ${NAME}=1 turns it on, so it is off\n`]);
  assert.deepEqual(outWrites, []);
});

test('an odd long value warns once with the value cut to 20 characters', (t) => {
  const odd = 'enabled-please-example-value';
  const { writes } = withEnv(t, odd);
  for (let i = 0; i < 3; i++) assert.equal(envFlag(NAME), false);
  assert.equal(writes.length, 1);
  assert.equal(writes[0], `zn_gate: ${NAME} is set to '${odd.slice(0, 20)}', but only ${NAME}=1 turns it on, so it is off\n`);
  assert.ok(!writes[0].includes(odd));
});

for (const value of [' 1', '1 ', '01', 'TRUE', 'on']) {
  test(`${JSON.stringify(value)} is not "1", so it is off and warns`, (t) => {
    const { writes } = withEnv(t, value);
    assert.equal(envFlag(NAME), false);
    assert.equal(writes.length, 1);
  });
}

test('a stderr that throws does not change the result', (t) => {
  withEnv(t, 'yes', () => { throw new Error('stderr closed'); });
  assert.equal(envFlag(NAME), false);
});
