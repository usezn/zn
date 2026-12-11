'use strict';
/* With NO_COLOR set, every message builder exported by lib/messages.js returns plain
 * text: no ANSI escape codes, in the quiet and the verbose (ZN_VERBOSE=1) forms.
 * The list below must name every exported function, so a new builder is checked too.
 * Inputs are fake values. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const m = require('../lib/messages');
const { tempDir } = require('./helpers/tmp');

// ESC (7-bit escape) and CSI (its 8-bit form): any ANSI code starts with one of them.
const ANSI = /[\u001b\u009b]/;

const DASH = 'https://dashboard.example.com';

// Exported functions that answer a yes/no question instead of building a message.
const PREDICATES = ['isNetworkFailure', 'looksLikeEmailInvite'];

// For each builder, the calls to check. `env` is the environment of the run (NO_COLOR, with or without ZN_VERBOSE).
const BUILDERS = {
  agentNote: () => [m.agentNote('example-agent'), m.agentNote('started from example-agent')],
  agentRefusal: () => [m.agentRefusal('example-action', 'example-agent')],
  notInteractive: () => [m.notInteractive('example-action')],
  clipboardUnreadable: () => [m.clipboardUnreadable(['fake-clip-one', 'fake-clip-two'])],
  clipboardTimedOut: () => [m.clipboardTimedOut(['fake-clip-one'], 5000)],
  passphraseStdinEmpty: () => [m.passphraseStdinEmpty()],
  teamJoinNoSubscription: () => [m.teamJoinNoSubscription('HTTP 402')],
  teamPendingKept: () => [m.teamPendingKept(0), m.teamPendingKept(2)],
  invalidDuration: () => [m.invalidDuration('5x')],
  unknownBackend: () => [m.unknownBackend('fake-backend', ['macos', 'passphrase'])],
  unlockNeedsTerminal: () => [m.unlockNeedsTerminal()],
  passphraseCancelled: () => [m.passphraseCancelled()],
  passphraseMismatch: () => [m.passphraseMismatch()],
  forgetLockFirst: () => [m.forgetLockFirst()],
  vaultAlreadyUnlocked: () => [m.vaultAlreadyUnlocked()],
  keychainProblem: (env) => ['macos', 'windows', 'libsecret', 'other'].flatMap((b) => [
    m.keychainProblem(b, 'save', { detail: 'fake detail', env }),
    m.keychainProblem(b, 'read', { slotIsVault: false, detail: 'fake detail', env }),
  ]),
  secretToolMissing: () => [m.secretToolMissing()],
  powershellMissing: () => [m.powershellMissing()],
  keychainHelperFailed: (env) => [m.keychainHelperFailed('fake detail', env)],
  keychainLostKey: (env) => [m.keychainLostKey('macos', env)],
  verboseDetail: (env) => [m.verboseDetail('fake detail', env)],
  vaultStartTimeout: () => [m.vaultStartTimeout()],
  vaultStartExited: (env) => [m.vaultStartExited(3, env)],
  vaultNotAnswering: (env) => [m.vaultNotAnswering('fake detail', env)],
  auditFailed: (env) => [m.auditFailed(42, 'fake error', env)],
  vaultLockedBecause: () => [m.vaultLockedBecause('idle', 15), m.vaultLockedBecause('expired'), m.vaultLockedBecause('manual')],
  connectFullAccess: () => [m.connectFullAccess('https://example.com/connect')],
  connectUnverified: (env) => [
    m.connectUnverified('ENOTFOUND', env),
    m.connectUnverified('HTTP 502', env),
    m.connectUnverified('EXAMPLE_VAR is set, so this was refused.', env),
  ],
  connectSaveFailed: () => [m.connectSaveFailed('disk full')],
  revokeNotReached: (env) => [
    m.revokeNotReached('ETIMEDOUT', 'zn_...abcd', DASH, env),
    m.revokeNotReached('HTTP 500', 'zn_...abcd', DASH, env),
    m.revokeNotReached('EXAMPLE_VAR is set, so this was refused.', 'zn_...abcd', DASH, env),
  ],
  connectNoStore: () => [m.connectNoStore('zn unlock --backend passphrase')],
  environmentRefusal: () => [
    m.environmentRefusal('EXAMPLE_VAR', 'a fake reason', true),
    m.environmentRefusal('EXAMPLE_VAR', 'a fake reason', false),
  ],
  pinsAgentRefusal: () => [m.pinsAgentRefusal('example-agent')],
  pinsError: () => [m.pinsError('unknown server')],
  teamJoinFailed: () => [m.teamJoinFailed('HTTP 403')],
  teamJoinTokenRejected: () => [m.teamJoinTokenRejected(), m.teamJoinTokenRejected('fake detail')],
  teamJoinNoNetwork: () => [m.teamJoinNoNetwork(), m.teamJoinNoNetwork('fake detail')],
  teamJoinNoPolicyYet: () => [m.teamJoinNoPolicyYet()],
  teamSyncNoNetwork: () => [m.teamSyncNoNetwork(), m.teamSyncNoNetwork('fake detail')],
  teamSyncInactive: () => [m.teamSyncInactive(0), m.teamSyncInactive(1), m.teamSyncInactive(3)],
  teamNotACommand: () => ['login', 'export', 'znj_fake', 'fake-command', 'x'.repeat(30)].map((s) => m.teamNotACommand(s)),
  DISCONNECT_UNLOCK_FIRST: () => [m.DISCONNECT_UNLOCK_FIRST('zn unlock')],
  disconnectVaultNotRemoved: () => [
    m.disconnectVaultNotRemoved('disk full', 'zn unlock', 'zn-gate disconnect'),
    m.disconnectVaultNotRemoved('the vault is locked; unlock it first', 'zn unlock', 'zn-gate disconnect'),
    m.disconnectVaultNotRemoved(undefined, 'zn unlock', 'zn-gate disconnect'),
  ],
  disconnectKeychainLeft: () => [m.disconnectKeychainLeft('locked', DASH, true), m.disconnectKeychainLeft('locked', DASH, false)],
  vaultDamaged: (env, dir) => [m.vaultDamaged(path.join(dir, 'vault.json'), 'is not valid JSON', 'fake parse error', env)],
};

// Run fn with process.env.NO_COLOR set (and ZN_VERBOSE as given), then restore both.
function withPlainEnv(verbose, fn) {
  const saved = { NO_COLOR: process.env.NO_COLOR, ZN_VERBOSE: process.env.ZN_VERBOSE };
  process.env.NO_COLOR = '1';
  if (verbose) process.env.ZN_VERBOSE = '1';
  else delete process.env.ZN_VERBOSE;
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('the list names every exported function of lib/messages.js', () => {
  const functions = Object.keys(m).filter((k) => typeof m[k] === 'function');
  const missing = functions.filter((k) => !(k in BUILDERS) && !PREDICATES.includes(k));
  assert.deepEqual(missing, [], 'add these builders to BUILDERS');
  const stale = Object.keys(BUILDERS).filter((k) => typeof m[k] !== 'function');
  assert.deepEqual(stale, [], 'these names are not exported functions');
});

for (const verbose of [false, true]) {
  const mode = verbose ? 'verbose' : 'quiet';

  for (const [name, build] of Object.entries(BUILDERS)) {
    test(name + ' returns plain text with NO_COLOR set (' + mode + ')', (t) => {
      const dir = tempDir(t, 'zn-messages-no-color-');
      const env = verbose ? { NO_COLOR: '1', ZN_VERBOSE: '1' } : { NO_COLOR: '1' };
      const outputs = withPlainEnv(verbose, () => build(env, dir));
      assert.ok(outputs.length > 0);
      for (const text of outputs) {
        assert.equal(typeof text, 'string');
        assert.ok(!ANSI.test(text), name + ' has an ANSI escape: ' + JSON.stringify(text));
      }
    });
  }

  test('every exported string constant is plain text with NO_COLOR set (' + mode + ')', () => {
    const constants = withPlainEnv(verbose, () => Object.keys(m).filter((k) => typeof m[k] === 'string'));
    assert.ok(constants.length > 0);
    for (const name of constants) {
      assert.ok(m[name].length > 0, name);
      assert.ok(!ANSI.test(m[name]), name + ' has an ANSI escape');
    }
  });
}

test('the verbose detail appears with NO_COLOR set, still without escape codes', () => {
  const text = withPlainEnv(true, () => m.vaultNotAnswering('fake detail', { NO_COLOR: '1', ZN_VERBOSE: '1' }));
  assert.ok(text.endsWith(' Detail: fake detail.'));
  assert.ok(!ANSI.test(text));
});

test('the predicates still answer with NO_COLOR set', () => {
  withPlainEnv(false, () => {
    assert.equal(m.isNetworkFailure('ENOTFOUND'), true);
    assert.equal(m.isNetworkFailure('HTTP 500'), false);
    assert.equal(m.looksLikeEmailInvite('https://example.com/team?invite=fake'), true);
    assert.equal(m.looksLikeEmailInvite('znj_fake'), false);
  });
});
