'use strict';
// Secrets must not reach the output of the CLI or the hook, in text or JSON: presigned URL signatures and
// credentials, Bearer tokens, an AWS key in a name or a path, and the absolute home folder in ledger messages.
// Every value is invented; the fake secrets are assembled from pieces, as the other tests do.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const FAKE_AWS = 'AKIA' + 'ZNTESTFAKE' + '000000';
const FAKE_SIG = 'FAKE' + 'SIG' + 'ZNTEST' + '000000';
const FAKE_CRED_TAIL = '%2F20261129%2Fus-east-1%2Fs3%2Faws4_request';
const FAKE_BEARER = 'FAKE' + 'FAKE' + 'FAKE' + 'FAKE' + 'FAKE' + '.FAKEFAKEFAKE.FAKEFAKEFAKE';
const PRESIGNED = 'https://example.com/x?X-Amz-Signature=' + FAKE_SIG + '&X-Amz-Credential=' + FAKE_AWS + FAKE_CRED_TAIL;

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args, { home, input } = {}) {
  const env = { ...process.env, ZN_LOCAL_ONLY: 'true', NO_COLOR: '1' };
  if (home) {
    env.HOME = home;
    env.USERPROFILE = home;
    env.ZN_HOME = path.join(home, '.zn');
  }
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, input: input || '', timeout: 60000 });
}

function assertNoSecret(text, label) {
  for (const bad of [FAKE_SIG, FAKE_CRED_TAIL, FAKE_AWS, FAKE_BEARER]) {
    assert.ok(!text.includes(bad), label + ' shows ' + bad.slice(0, 8) + '...');
  }
}

test('the redactor masks a presigned signature and credential, and keeps the host and path', () => {
  const { redactSecrets } = require('../lib/rules');
  const out = redactSecrets(PRESIGNED).sanitized;
  assert.ok(out.startsWith('https://example.com/x?X-Amz-Signature=[REDACTED_SECRET]&X-Amz-Credential='), out);
  assertNoSecret(out, 'redactSecrets');
});

test('the scrubber engine masks a presigned signature and a bare Bearer token', () => {
  const engine = require('../lib/scrub/engine');
  const { redact } = require('../lib/audit');
  const text = 'curl -H \'Bearer ' + FAKE_BEARER + '\' ' + PRESIGNED;
  const spans = engine.scan(text, { exact: false, pii: false }).map((s) => s.type);
  assert.ok(spans.includes('BEARER_TOKEN'), spans.join(','));
  const shown = redact(text);
  assert.ok(shown.includes('example.com/x'), shown);
  assertNoSecret(shown, 'audit redact');
});

test('zn scan text and JSON samples show no presigned signature or credential', () => {
  const dir = tempDir('zn-leak-scan-');
  try {
    fs.writeFileSync(path.join(dir, 'config.py'), 'URL = "' + PRESIGNED + '"\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'curl -H "Authorization: Bearer ' + FAKE_BEARER + '" ' + PRESIGNED + '\n');
    const text = runCli(['scan', dir, '--all']);
    assertNoSecret(text.stdout + text.stderr, 'scan text');
    assert.ok(text.stdout.includes('example.com/x'), 'the host and path stay readable');
    const json = runCli(['scan', dir, '--all', '--format', 'json']);
    assertNoSecret(json.stdout, 'scan json');
    assert.ok(json.stdout.includes('example.com/x'), 'the host and path stay readable in JSON');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the PostToolUse hook keeps a Bearer token out of updatedToolOutput', () => {
  const home = tempDir('zn-leak-hook-');
  try {
    const event = JSON.stringify({
      hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: 'fake-sess-1', cwd: home,
      tool_input: { command: 'cat creds' },
      tool_response: { stdout: 'aws_access_key_id = ' + FAKE_AWS + '\n' + 'Bearer ' + FAKE_BEARER + '\n' },
    });
    const r = runCli(['hook', 'claude-code'], { home, input: event });
    assertNoSecret(r.stdout + r.stderr, 'hook output');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the hook names an unknown agent without echoing the argument', () => {
  const home = tempDir('zn-leak-agent-');
  try {
    const r = runCli(['hook', 'Bearer ' + FAKE_BEARER + ' ' + FAKE_AWS], { home, input: '{}' });
    assertNoSecret(r.stdout + r.stderr, 'unknown agent message');
    assert.ok(!/AKIA|Bearer/.test(r.stderr), r.stderr);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a missing scan path with a key id in its name is shown without the key', () => {
  const home = tempDir('zn-leak-missing-');
  try {
    const r = runCli(['scan', path.join(home, 'missing-' + FAKE_AWS)], { home });
    assert.notStrictEqual(r.status, 0);
    assert.ok(!r.stderr.includes(FAKE_AWS), r.stderr);
    assert.ok(r.stderr.includes('[REDACTED_AWS_KEY]'), r.stderr);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('evidence verify shows the ledger path with ~ instead of the home folder', () => {
  const home = tempDir('zn-leak-ledger-');
  try {
    fs.mkdirSync(path.join(home, '.zn'));
    fs.writeFileSync(path.join(home, '.zn', 'evidence.jsonl'), '{"seq":1,"cmd":"broken"\n');
    const r = runCli(['evidence', '--verify'], { home });
    const out = r.stdout + r.stderr;
    assert.ok(!out.includes(home), out);
    assert.ok(out.includes('~'), out);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
