'use strict';

process.env.ZN_STATS = 'off';

// A Windows device path that names no drive cannot be checked, so it is refused. classifyPath refuses it first; the three callers
// of resolvedOrDeny refuse it again. No command reaches that second refusal today, because both read the same environment. These
// tests call the three functions with a context that is older than the environment, where only the second refusal is left.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

// policy.js with the Windows path rules on any host. The functions under test are internal: they are taken from the
// objects that policy.js hands to policy-commands.js and gets back from it.
let shared = null;
let commands = null;
const file = require.resolve('../lib/hooks/policy.js');
const realLoad = Module._load;
delete require.cache[file];
Module._load = function (request) {
  if (request === 'path') return path.win32;
  const loaded = realLoad.apply(this, arguments);
  if (request !== './policy-commands') return loaded;
  return (deps) => { shared = deps; commands = loaded(deps); return commands; };
};
try { require(file); } finally { Module._load = realLoad; delete require.cache[file]; }

function asWindows(fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

const HOME = 'C:\\Users\\example';
const CWD = 'C:\\work\\app';
const VOLUME = '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}';
const base = { home: HOME, cwd: CWD, env: {} };

/** Options whose saved context does not know $DIR while the environment does. */
function olderContext() {
  return { ...base, ctx: shared.contextOf(base), env: { DIR: VOLUME } };
}

test('classifyPath refuses a device path without a drive before the second guard', () => asWindows(() => {
  for (const name of ['.env', 'server.pem', 'notes.txt']) {
    assert.equal(shared.classifyPath(VOLUME + '\\' + name, base).kind, 'unresolved', name);
    assert.equal(shared.resolvedOrDeny(VOLUME + '\\' + name, base).deny, shared.UNRESOLVED_MESSAGE, name);
  }
}));

test('readDenial refuses a .env whose folder names no drive when its context is older', () => asWindows(() => {
  const opts = olderContext();
  assert.equal(shared.classifyPath('$DIR/.env', opts).kind, 'dotenv');
  assert.equal(shared.readDenial('$DIR/.env', opts), shared.UNRESOLVED_MESSAGE);
}));

test('keyFileDenial refuses a key file whose folder names no drive when its context is older', () => asWindows(() => {
  const opts = olderContext();
  const c = shared.classifyPath('$DIR/server.pem', opts);
  assert.equal(c.kind, 'keyfile');
  assert.equal(shared.keyFileDenial('$DIR/server.pem', c, opts), shared.UNRESOLVED_MESSAGE);
}));

test('dotenvElsewhereDenial refuses a path whose folder names no drive', () => asWindows(() => {
  for (const [name, kind] of [['.env', 'dotenv'], ['server.pem', 'keyfile']]) {
    assert.equal(commands.dotenvElsewhereDenial('$DIR/' + name, olderContext(), kind), shared.UNRESOLVED_MESSAGE, name);
  }
}));
