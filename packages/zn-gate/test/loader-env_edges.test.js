'use strict';
// Edge cases for isLoaderVar and withoutLoaderVars in lib/loader-env.js: empty and non-string input, names at the
// boundary of the list, and the order of the preload and opaque checks. Every value is an inert example; nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');

const { isLoaderVar, withoutLoaderVars } = require('../lib/loader-env');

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
