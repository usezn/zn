'use strict';

process.env.ZN_STATS = 'off';

// The cosign child gets an allowlisted environment: trust root, log and certificate settings that the agent
// environment carries (a project can set them) never reach it, and HOME comes from the account database.
// A stub cosign writes the environment it sees to a file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sig = require('../lib/instruction-signatures');
const { tempDir } = require('./helpers/tmp');

const posix = process.platform !== 'win32';

const PLANTED = {
  COSIGN_EXPERIMENTAL: '1',
  COSIGN_REPOSITORY: 'registry.example.invalid/planted',
  SIGSTORE_ROOT_FILE: '/srv/example/planted-root.pem',
  SIGSTORE_REKOR_PUBLIC_KEY: '/srv/example/planted-rekor.pub',
  SIGSTORE_CT_LOG_PUBLIC_KEY_FILE: '/srv/example/planted-ctlog.pub',
  TUF_ROOT: '/srv/example/planted-tuf',
  TUF_MIRROR: 'https://tuf.example.invalid',
  HOME: '/srv/example/planted-home',
  ZN_EXAMPLE_OTHER: 'not-for-cosign',
};

function setup(t) {
  const dir = tempDir(t, 'zn-sig-env-');
  const file = path.join(dir, 'CLAUDE.md');
  fs.writeFileSync(file, 'Run the tests.\n');
  fs.writeFileSync(file + '.sig', 'x\n');
  const key = path.join(dir, 'cosign.pub');
  fs.writeFileSync(key, 'example public key\n');
  const bin = path.join(dir, 'cosign');
  fs.writeFileSync(bin, ['#!/bin/sh', 'env > "$(dirname "$0")/cosign.env"', 'exit 0'].join('\n') + '\n', { mode: 0o755 });
  return { dir, file, key, tool: bin, envFile: path.join(dir, 'cosign.env') };
}

function seen(envFile) {
  const out = {};
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

test('cosign does not see trust root, log or certificate settings from the parent environment', { skip: !posix }, (t) => {
  const e = setup(t);
  const saved = {};
  for (const k of Object.keys(PLANTED)) saved[k] = process.env[k];
  Object.assign(process.env, PLANTED);
  try {
    const settings = sig.settingsOf({ instructionSignatures: true, instructionSignatureKey: e.key });
    assert.equal(sig.statusOf(e.file, settings, { tool: e.tool, localOnly: false }), 'verified');
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
  const env = seen(e.envFile);
  for (const k of Object.keys(env)) {
    assert.ok(!/^(COSIGN_|SIGSTORE_|TUF_)/.test(k), 'cosign saw ' + k);
  }
  assert.equal(env.ZN_EXAMPLE_OTHER, undefined);
  assert.notEqual(env.HOME, PLANTED.HOME);
  assert.equal(env.HOME, os.userInfo().homedir);
});

test('cosignEnv keeps PATH and proxy settings and drops everything else', { skip: !posix }, () => {
  const env = sig.cosignEnv(Object.assign({ PATH: '/usr/bin:/bin', HTTPS_PROXY: 'http://proxy.example.com:3128', no_proxy: 'example.test' }, PLANTED));
  assert.equal(env.PATH, '/usr/bin:/bin');
  assert.equal(env.HTTPS_PROXY, 'http://proxy.example.com:3128');
  assert.equal(env.no_proxy, 'example.test');
  for (const k of Object.keys(PLANTED)) {
    if (k !== 'HOME') assert.equal(env[k], undefined, k + ' reached cosign');
  }
  assert.equal(env.HOME, os.userInfo().homedir);
});

test('lower-case spellings of trust settings are dropped too', { skip: !posix }, () => {
  const env = sig.cosignEnv({ PATH: '/usr/bin', tuf_root: '/srv/example/planted-tuf', sigstore_root_file: '/srv/example/x.pem', path: '/srv/example/bin' });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
});
