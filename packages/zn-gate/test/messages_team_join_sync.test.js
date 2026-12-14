'use strict';
/* Exact text of the team join and sync messages in lib/messages.js.
 * withDetails is not exported, so it is checked through the builders that use it:
 * a detail adds a "details:" line, an empty or missing detail adds nothing.
 * These pin today's behaviour. */

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../lib/messages');

const DETAIL = 'connect ECONNREFUSED api.example.com:443';

const TOKEN_REJECTED = 'This join token is expired, already used or not valid, so this machine was not connected. ' +
  'Ask your organization admin for a new invitation, then run: zn team join <new token>';
const JOIN_NO_NETWORK = 'Could not reach the zn server, so this machine was not connected. ' +
  'Check your internet connection and run the same command again: zn team join <token>';
const SYNC_NO_NETWORK = 'Could not reach the zn server. Nothing was changed. Check your internet connection and run again: zn team sync';

const WITH_DETAILS = [
  ['teamJoinTokenRejected', m.teamJoinTokenRejected, TOKEN_REJECTED, 'zn team join'],
  ['teamJoinNoNetwork', m.teamJoinNoNetwork, JOIN_NO_NETWORK, 'zn team join'],
  ['teamSyncNoNetwork', m.teamSyncNoNetwork, SYNC_NO_NETWORK, 'zn team sync'],
];

for (const [name, build, text, step] of WITH_DETAILS) {
  test(name + ' with a detail adds one details line', () => {
    assert.equal(build(DETAIL), text + '\ndetails: ' + DETAIL);
  });

  test(name + ' with an empty detail is the plain text', () => {
    assert.equal(build(''), text);
  });

  test(name + ' with a missing detail is the plain text', () => {
    assert.equal(build(), text);
    assert.equal(build(undefined), text);
    assert.equal(build(null), text);
  });

  test(name + ' names a next step before the details line', () => {
    const first = build(DETAIL).split('\ndetails: ')[0];
    assert.ok(first.includes('run'), first);
    assert.ok(first.includes(step), first);
  });
}

test('teamJoinTokenRejected uses the exported constant', () => {
  assert.equal(m.TEAM_JOIN_TOKEN_REJECTED, TOKEN_REJECTED);
});

test('withDetails keeps the detail as it is, without trimming', () => {
  assert.equal(m.teamSyncNoNetwork(' a\nb '), SYNC_NO_NETWORK + '\ndetails:  a\nb ');
});

const INACTIVE = 'Your organization is not active on zn right now: ask your organization admin. ';
const INACTIVE_END = 'Once it is active, run: zn team sync';

test('teamSyncInactive with no pending records', () => {
  assert.equal(m.teamSyncInactive(0), INACTIVE + 'Nothing is lost. ' + INACTIVE_END);
});

test('teamSyncInactive with a missing or empty count', () => {
  assert.equal(m.teamSyncInactive(), INACTIVE + 'Nothing is lost. ' + INACTIVE_END);
  assert.equal(m.teamSyncInactive(''), INACTIVE + 'Nothing is lost. ' + INACTIVE_END);
});

test('teamSyncInactive with one pending record', () => {
  assert.equal(m.teamSyncInactive(1),
    INACTIVE + 'Nothing is lost: 1 audit record stays on this machine and is sent when it is active again. ' + INACTIVE_END);
});

test('teamSyncInactive with several pending records', () => {
  assert.equal(m.teamSyncInactive(3),
    INACTIVE + 'Nothing is lost: 3 audit records stay on this machine and are sent when it is active again. ' + INACTIVE_END);
});

const COMMANDS = ' is not a zn command. Commands: zn team join <token>, zn team status, zn team sync, zn team leave. All options: zn team --help';

test('teamNotACommand for login and export points to the right commands', () => {
  assert.equal(m.teamNotACommand('login'),
    "'zn team login' is not a zn command. To connect this machine run: zn team join <token>. To export the audit log run: zn vault log export --otlp");
  assert.equal(m.teamNotACommand('export'),
    "'zn team export' is not a zn command. To export the audit log run: zn vault log export --otlp. To connect this machine run: zn team join <token>");
});

test('teamNotACommand with an unknown word', () => {
  assert.equal(m.teamNotACommand('example'), "'zn team example'" + COMMANDS);
});

test('teamNotACommand with an empty or missing word', () => {
  assert.equal(m.teamNotACommand(''), "'zn team '" + COMMANDS);
  assert.equal(m.teamNotACommand(), "'zn team undefined'" + COMMANDS);
});

test('teamNotACommand never echoes a join token', () => {
  const fake = 'znj_EXAMPLE_FAKE_TOKEN';
  for (const sub of [fake, ' ' + fake, fake.toUpperCase()]) {
    const out = m.teamNotACommand(sub);
    assert.equal(out, 'That looks like a join token. Run: zn team join <token>');
    assert.ok(!out.includes('EXAMPLE'));
  }
});

test('teamNotACommand hides a long word and replaces control characters', () => {
  assert.equal(m.teamNotACommand('x'.repeat(21)), "'zn team that'" + COMMANDS);
  assert.equal(m.teamNotACommand('x'.repeat(20)), "'zn team " + 'x'.repeat(20) + "'" + COMMANDS);
  assert.equal(m.teamNotACommand('a\nb\u007f'), "'zn team a b '" + COMMANDS);
});

test('every team join and sync message names a next step', () => {
  const all = [
    m.teamJoinTokenRejected(DETAIL), m.teamJoinNoNetwork(), m.teamSyncNoNetwork(''),
    m.teamSyncInactive(0), m.teamSyncInactive(2),
    m.teamNotACommand('login'), m.teamNotACommand('export'), m.teamNotACommand('example'),
    m.teamNotACommand('znj_EXAMPLE'), m.teamNotACommand('x'.repeat(30)),
  ];
  for (const text of all) assert.match(text.split('\ndetails: ')[0], /(\brun\b[^.]*|Commands): zn /i, text);
});
