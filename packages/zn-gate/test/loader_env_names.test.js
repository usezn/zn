'use strict';
// loaderVarsIn lists the loader variable names found in an environment object, sorted, and nothing else.
// The environment here is a plain fake object: process.env is never read or changed.

const test = require('node:test');
const assert = require('node:assert/strict');

const loaderEnv = require('../lib/loader-env');

test('loaderVarsIn returns only the loader names, sorted', () => {
  const preload = loaderEnv.LOADER_PRELOAD[0];
  const named = loaderEnv.LOADER_NAMES[0];
  const env = {
    PATH: '/usr/bin',
    [preload]: '/tmp/example/fake.so',
    HOME: '/home/example',
    [named]: '/tmp/example/fake',
    LANG: 'C',
  };
  assert.deepEqual(loaderEnv.loaderVarsIn(env), [preload, named].sort());
});

test('loaderVarsIn returns an empty list for an environment with no loader names', () => {
  assert.deepEqual(loaderEnv.loaderVarsIn({ PATH: '/usr/bin', HOME: '/home/example' }), []);
});

test('loaderVarsIn returns an empty list for no environment', () => {
  assert.deepEqual(loaderEnv.loaderVarsIn(undefined), []);
});
