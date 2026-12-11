'use strict';
// symbolsEnabled as the CLI calls it: with process.env and, by default,
// process.stdout. Each test changes the real environment and stdout's isTTY,
// then puts them back in a finally block.
const test = require('node:test');
const assert = require('node:assert');
const { symbolsEnabled, sym, ruleLine } = require('../lib/term');

// The variables the module reads. There is no other plain-output variable.
const VARS = ['NO_COLOR', 'TERM', 'CI'];

/** Runs fn with the given variables set (undefined removes one) and stdout.isTTY set. */
function withEnv(vars, isTTY, fn) {
  const saved = {};
  for (const name of VARS) saved[name] = process.env[name];
  const hadTTY = Object.prototype.hasOwnProperty.call(process.stdout, 'isTTY');
  const savedTTY = process.stdout.isTTY;
  try {
    for (const name of VARS) delete process.env[name];
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    process.stdout.isTTY = isTTY;
    return fn();
  } finally {
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    if (hadTTY) process.stdout.isTTY = savedTTY;
    else delete process.stdout.isTTY;
  }
}

test('symbols are on for a terminal stdout with a clean environment', () => {
  withEnv({ TERM: 'xterm-256color' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), true);
    assert.strictEqual(sym(process.env, '✔'), '✔ ');
    assert.strictEqual(ruleLine(process.env, 3), '───');
  });
});

test('NO_COLOR with a value turns symbols off', () => {
  withEnv({ NO_COLOR: '1' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), false);
    assert.strictEqual(sym(process.env, '✔'), '[ok] ');
    assert.strictEqual(ruleLine(process.env, 3), '---');
  });
});

test('an empty NO_COLOR does not turn symbols off', () => {
  withEnv({ NO_COLOR: '' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), true);
  });
});

test('TERM=dumb turns symbols off, other TERM values do not', () => {
  withEnv({ TERM: 'dumb' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), false);
    assert.strictEqual(sym(process.env, '✖'), '[x] ');
  });
  withEnv({ TERM: 'vt100' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), true);
  });
});

test('CI with a value turns symbols off, an empty CI does not', () => {
  withEnv({ CI: 'true' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), false);
  });
  withEnv({ CI: '' }, true, () => {
    assert.strictEqual(symbolsEnabled(process.env), true);
  });
});

test('a stdout that is not a terminal (a pipe) turns symbols off', () => {
  withEnv({}, false, () => {
    assert.strictEqual(symbolsEnabled(process.env), false);
    assert.strictEqual(sym(process.env, '!'), '[!] ');
    assert.strictEqual(ruleLine(process.env, 2), '--');
  });
  withEnv({}, undefined, () => {
    assert.strictEqual(symbolsEnabled(process.env), false);
  });
});

test('an explicit stream wins over process.stdout', () => {
  withEnv({}, false, () => {
    assert.strictEqual(symbolsEnabled(process.env, { isTTY: true }), true);
  });
  withEnv({}, true, () => {
    assert.strictEqual(symbolsEnabled(process.env, { isTTY: false }), false);
    assert.strictEqual(symbolsEnabled(process.env, { isTTY: 1 }), false);
  });
});

test('the environment and stdout are restored after each change', () => {
  const before = VARS.map((name) => [name, name in process.env, process.env[name]]);
  const ttyBefore = process.stdout.isTTY;
  try {
    withEnv({ NO_COLOR: '1', TERM: 'dumb', CI: '1' }, true, () => {
      throw new Error('stop inside');
    });
  } catch (err) {
    assert.strictEqual(err.message, 'stop inside');
  }
  const after = VARS.map((name) => [name, name in process.env, process.env[name]]);
  assert.deepStrictEqual(after, before);
  assert.strictEqual(process.stdout.isTTY, ttyBefore);
});
