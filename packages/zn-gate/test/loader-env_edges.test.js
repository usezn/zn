'use strict';
// Edge cases for isLoaderVar, withoutLoaderVars and preloadOrOpaqueIn in lib/loader-env.js: empty and non-string input, names at the
// boundary of the list, and the order of the preload and opaque checks. Every value is an inert example; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');

const { isLoaderVar, withoutLoaderVars, preloadOrOpaqueIn, OPAQUE_WRITE } = require('../lib/loader-env');

test('isLoaderVar: empty and non-string names are not loader variables', () => {
  for (const n of ['', null, undefined, 0, 42, {}, []]) assert.equal(isLoaderVar(n), false, String(n));
});

test('isLoaderVar: a bare prefix matches, in any case', () => {
  for (const n of ['LD_', 'ld_', 'DYLD_', 'Dyld_example', 'LD_EXAMPLE_ONLY']) assert.equal(isLoaderVar(n), true, n);
  for (const n of ['LD', 'DYLD', 'XLD_PRELOAD', 'X_LD_PRELOAD', ' LD_PRELOAD']) assert.equal(isLoaderVar(n), false, n);
});

test('isLoaderVar: listed names match whole, in any case, and nothing longer or padded', () => {
  for (const n of ['ENV', 'env', 'node_path', 'NoDe_OpTiOnS', '_JAVA_OPTIONS', 'perl5opt']) assert.equal(isLoaderVar(n), true, n);
  for (const n of ['ENVX', 'XENV', 'NODE_PATH_X', 'NODE_PATH ', ' NODE_PATH', 'JAVA_OPTIONS', 'PYTHONPATH2']) assert.equal(isLoaderVar(n), false, n);
});

test('withoutLoaderVars: a missing environment gives an empty object', () => {
  assert.deepEqual(withoutLoaderVars(null), {});
  assert.deepEqual(withoutLoaderVars(undefined), {});
  assert.deepEqual(withoutLoaderVars({}), {});
});

test('withoutLoaderVars: drops loader variables with empty values and in any case, keeps other values as they are', () => {
  const env = { PATH: '/usr/bin', ld_preload: '/tmp/example.so', LD_LIBRARY_PATH: '', node_options: '--example', EMPTY: '', UNSET: undefined };
  const out = withoutLoaderVars(env);
  assert.deepEqual(out, { PATH: '/usr/bin', EMPTY: '', UNSET: undefined });
  assert.ok(Object.prototype.hasOwnProperty.call(out, 'UNSET'));
});

test('withoutLoaderVars: returns a new object and leaves the input unchanged', () => {
  const env = { HOME: '/home/example', NODE_OPTIONS: '--example' };
  const out = withoutLoaderVars(env);
  assert.notEqual(out, env);
  assert.deepEqual(env, { HOME: '/home/example', NODE_OPTIONS: '--example' });
  out.HOME = '/changed';
  assert.equal(env.HOME, '/home/example');
});

test('withoutLoaderVars: only own enumerable string keys are copied', () => {
  const proto = { INHERITED: 'x' };
  const env = Object.create(proto);
  env.OWN = 'y';
  Object.defineProperty(env, 'HIDDEN', { value: 'z', enumerable: false });
  env[Symbol('example')] = 'w';
  assert.deepEqual(withoutLoaderVars(env), { OWN: 'y' });
});

test('preloadOrOpaqueIn: empty and non-string input gives null', () => {
  for (const t of ['', null, undefined, 42]) assert.equal(preloadOrOpaqueIn(t), null, String(t));
});

test('preloadOrOpaqueIn: plain writes without a preload name give null', () => {
  for (const t of ['echo A=b > .env', 'echo "API_URL=$URL" >> .env', 'echo A=1 >> "$DIR/.env"', "printf 'TOKEN=%s\\n' \"$T\" > .env"]) {
    assert.equal(preloadOrOpaqueIn(t), null, t);
  }
});

test('preloadOrOpaqueIn: a preload name set to a value is returned', () => {
  assert.equal(preloadOrOpaqueIn('echo LD_PRELOAD=/tmp/example.so >> .env'), 'LD_PRELOAD');
  assert.equal(preloadOrOpaqueIn('echo DYLD_INSERT_LIBRARIES=/tmp/example.dylib > .env'), 'DYLD_INSERT_LIBRARIES');
  assert.equal(preloadOrOpaqueIn('echo "LD_PRE""LOAD=x" > .env'), 'LD_PRELOAD');
  assert.equal(preloadOrOpaqueIn('printf "A=1\\nLD_AUDIT=x" > .env'), 'LD_AUDIT');
  assert.equal(preloadOrOpaqueIn('echo LD_PRELOAD= x > .env'), 'LD_PRELOAD');
});

test('preloadOrOpaqueIn: an empty assignment is allowed, a bare mention is not', () => {
  assert.equal(preloadOrOpaqueIn('echo LD_PRELOAD= >> .env'), null);
  assert.equal(preloadOrOpaqueIn('echo LD_PRELOAD=""'), null);
  assert.equal(preloadOrOpaqueIn('export LD_PRELOAD'), 'LD_PRELOAD');
});

test('preloadOrOpaqueIn: names outside the write list, other case or glued to a word give null', () => {
  for (const t of ['echo LD_DEBUG=all > .env', 'echo ld_preload=x > .env', 'echo XLD_PRELOAD=x > .env', 'echo LD_PRELOAD_EXAMPLE=1 > .env']) {
    assert.equal(preloadOrOpaqueIn(t), null, t);
  }
});

test('preloadOrOpaqueIn: opaque writes, and opts.opaque turns only that check off', () => {
  for (const t of ['echo $X > .env', 'echo * > .env', "printf '%s=%s\\n' \"$K\" x > .env", 'echo "unterminated $X']) {
    assert.equal(preloadOrOpaqueIn(t), OPAQUE_WRITE, t);
    assert.equal(preloadOrOpaqueIn(t, { opaque: false }), null, t);
    assert.equal(preloadOrOpaqueIn(t, { opaque: 0 }), OPAQUE_WRITE, t); // only false turns it off
    assert.equal(preloadOrOpaqueIn(t, undefined), OPAQUE_WRITE, t);
  }
});

test('preloadOrOpaqueIn: a preload name wins over an opaque write, also with opts.opaque false', () => {
  const t = 'echo LD_PRELOAD=x > .env; echo $Y >> .env';
  assert.equal(preloadOrOpaqueIn(t), 'LD_PRELOAD');
  assert.equal(preloadOrOpaqueIn(t, { opaque: false }), 'LD_PRELOAD');
});
