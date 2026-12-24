'use strict';

// A limit hit while the text inside $'...' is read again must refuse the line, whatever command is in the quotes, and
// every rule must apply to the decoded text. Cases: test/fixtures/ansi_c_cap_cases.json (shared with the Python twin,
// tests/test_destructive_ansi_c_caps.py). Fictitious values only; nothing here is run.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');
const FX = require('./fixtures/ansi_c_cap_cases.json');

function prefix(pad) {
  const p = FX.pads[pad];
  return p.assign ? 'L=' + 'a'.repeat(p.assign) + '; ' + 'echo $L; '.repeat(p.uses) : '';
}

// The first letter of the body is written as a hex escape, so only the ANSI-C reading can see the command.
function command(pad, body) {
  return "bash -c $'" + prefix(pad) + '\\x' + body.charCodeAt(0).toString(16) + body.slice(1) + "'";
}

function plain(pad, body) {
  return "bash -c '" + prefix(pad) + body + "'";
}

function check(cmd) {
  const r = checkCommand(cmd);
  return [r.verdict, r.rule];
}

for (const pad of Object.keys(FX.pads)) {
  const over = pad.startsWith('over');
  for (const body of FX.bodies) {
    test('ansi-c ' + pad + ' ' + body.id, () => {
      const got = check(command(pad, body.text));
      if (body.rule && !over) {
        assert.deepEqual(got, ['block', 'destructive:' + body.rule]);
      } else if (body.rule) {
        assert.equal(got[0], 'block');
        assert.ok(got[1] === 'destructive:' + body.rule || got[1] === 'destructive:too_many_commands', got[1]);
      } else if (!over) {
        assert.deepEqual(got, ['allow', 'none']);
      }
    });
  }
}

test('the same over-cap lines in plain quotes are refused (the plain reading is the reference)', () => {
  for (const pad of ['over_many_uses', 'over_long_value']) {
    for (const body of FX.bodies.filter((b) => b.rule)) {
      assert.equal(checkCommand(plain(pad, body.text)).verdict, 'block', pad + ' ' + body.id);
    }
  }
});

// The locale form $"..." is read like "..." (bash only translates the text, it does not stop it from running).
test('a command string in the locale form is unwrapped, with and without padding', () => {
  for (const pad of Object.keys(FX.pads)) {
    const over = pad.startsWith('over');
    for (const body of FX.bodies) {
      const got = check('bash -c $"' + prefix(pad) + body.text + '"');
      if (body.rule && !over) assert.deepEqual(got, ['block', 'destructive:' + body.rule], pad + ' ' + body.id);
      else if (body.rule) assert.equal(got[0], 'block', pad + ' ' + body.id);
      else if (!over) assert.deepEqual(got, ['allow', 'none'], pad + ' ' + body.id);
    }
  }
  assert.deepEqual(check('sh -c $"rm -rf /"'), ['block', 'destructive:rm_root_home']);
  assert.deepEqual(check('echo $"hello"'), ['allow', 'none']);
});
