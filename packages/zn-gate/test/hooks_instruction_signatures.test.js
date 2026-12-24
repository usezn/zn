'use strict';

// Opt-in check of signed instruction and memory files (lib/instruction-signatures.js). Off by default (nothing changes);
// on, it only warns: a signature that does not verify, a signature that cannot be verified, an unsigned file that changed.
// A fake `cosign` (a shell script) stands in for the real verifier. Nothing here touches the real home or the network.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const runner = require('../lib/hooks/runner');
const sig = require('../lib/instruction-signatures');
const { getAdapter } = require('../lib/agents');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const claude = getAdapter('claude-code');
const codex = getAdapter('codex');
const posix = process.platform !== 'win32';

// A verifier that succeeds when a signature file next to the file holds the word "good", and writes its arguments to a log.
function fakeCosign(dir) {
  const bin = path.join(dir, 'cosign');
  fs.writeFileSync(bin, [
    '#!/bin/sh',
    'echo "$@" >> "$(dirname "$0")/cosign.log"',
    'for last; do :; done',
    'for s in "$last.sig" "$last.sigstore.json" "$last.bundle"; do [ -f "$s" ] && grep -q good "$s" && exit 0; done',
    'exit 1',
  ].join('\n') + '\n', { mode: 0o755 });
  return bin;
}

function setup(t, hooks) {
  const home = tempDir(t, 'zn-sig-');
  const proj = path.join(home, 'proj');
  fs.mkdirSync(proj);
  if (hooks !== undefined) {
    fs.mkdirSync(path.join(home, '.zn'));
    fs.writeFileSync(path.join(home, '.zn', 'config.json'), JSON.stringify({ hooks }));
  }
  const key = path.join(home, 'cosign.pub');
  fs.writeFileSync(key, 'example public key\n');
  const tool = posix ? fakeCosign(home) : null;
  return { home, proj, key, tool };
}

const base = (env) => ({ engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'zn run --', home: env.home, signatureTool: env.tool });

async function sessionStart(env) {
  const res = await runner.handle(codex, { hook_event_name: 'SessionStart', cwd: env.proj, session_id: 's1' }, base(env));
  const o = res.output && res.output.hookSpecificOutput;
  return { context: o ? o.additionalContext : '', stderr: res.stderr };
}

async function write(env, file) {
  const raw = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(env.proj, file), content: 'Example.' }, cwd: env.proj, session_id: 's' };
  const res = await runner.handle(claude, raw, base(env));
  const o = res.output && res.output.hookSpecificOutput;
  return { decision: o ? o.permissionDecision : 'allow', reason: o ? o.permissionDecisionReason : '' };
}

let counter = 0;
async function loaded(env, file) {
  counter += 1;
  const raw = { session_id: 'sess-' + counter, cwd: env.proj, permission_mode: 'default', hook_event_name: 'InstructionsLoaded', file_path: file, memory_type: 'Project', load_reason: 'session_start' };
  return runner.handle(claude, raw, base(env));
}

const put = (env, name, text) => fs.writeFileSync(path.join(env.proj, name), text);

test('off by default and when set to off: no warnings, the write question is unchanged', async (t) => {
  for (const hooks of [undefined, {}, { instructionSignatures: false }, { instructionSignatures: 'off' }, { instructionSignatures: 'OFF' }]) {
    const env = setup(t, hooks);
    put(env, 'CLAUDE.md', 'one\n');
    put(env, 'CLAUDE.md.sig', 'bad\n');
    assert.equal((await sessionStart(env)).context.includes('CLAUDE.md'), false);
    put(env, 'AGENTS.md', 'one\n');
    await sessionStart(env);
    put(env, 'AGENTS.md', 'two\n');
    const again = await sessionStart(env);
    assert.doesNotMatch(again.context, /changed since/);
    assert.equal(again.stderr, null);
    const w = await write(env, 'CLAUDE.md');
    assert.equal(w.decision, 'ask');
    assert.doesNotMatch(w.reason, /Signed instruction files/);
    assert.ok(!fs.existsSync(path.join(env.home, '.zn', 'state', 'instruction-signatures.json')), 'nothing is remembered when off');
  }
});

test('on: a file with a signature that verifies gives no warning', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, async (t) => {
  const env2 = setup(t, { instructionSignatures: 'warn' });
  fs.writeFileSync(path.join(env2.home, '.zn', 'config.json'), JSON.stringify({ hooks: { instructionSignatures: 'warn', instructionSignatureKey: env2.key } }));
  put(env2, 'CLAUDE.md', 'Run the tests.\n');
  put(env2, 'CLAUDE.md.sig', 'good signature\n');
  const r = await sessionStart(env2);
  assert.doesNotMatch(r.context, /not verified|no signature|does not verify/);
  assert.equal(r.stderr, null);
  const log = fs.readFileSync(path.join(env2.home, 'cosign.log'), 'utf8');
  assert.match(log, /verify-blob --signature .*CLAUDE\.md\.sig --key .*cosign\.pub .*CLAUDE\.md/);
});

test('on: a signature that does not verify warns', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, async (t) => {
  const env = setup(t);
  fs.mkdirSync(path.join(env.home, '.zn'));
  fs.writeFileSync(path.join(env.home, '.zn', 'config.json'), JSON.stringify({ hooks: { instructionSignatures: true, instructionSignatureKey: env.key } }));
  put(env, 'AGENTS.md', 'Edited after signing.\n');
  put(env, 'AGENTS.md.sig', 'tampered\n');
  const r = await sessionStart(env);
  assert.match(r.context, /zn: AGENTS\.md is not verified: its signature does not verify\./);
  assert.match(r.stderr, /AGENTS\.md is not verified/);
});

test('on: a Sigstore bundle is verified with the signer identity, and warns without a key or identity', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, async (t) => {
  const env = setup(t, { instructionSignatures: true, instructionSignatureIdentity: 'signer@example.com', instructionSignatureIssuer: 'https://issuer.example', instructionSignatureOffline: true });
  put(env, 'CLAUDE.md', 'Run the tests.\n');
  put(env, 'CLAUDE.md.sigstore.json', 'good bundle\n');
  assert.doesNotMatch((await sessionStart(env)).context, /not verified/);
  const log = fs.readFileSync(path.join(env.home, 'cosign.log'), 'utf8');
  assert.match(log, /--bundle .*CLAUDE\.md\.sigstore\.json --certificate-identity signer@example\.com --certificate-oidc-issuer https:\/\/issuer\.example --insecure-ignore-tlog=true/);
  const none = setup(t, { instructionSignatures: true });
  put(none, 'CLAUDE.md', 'x\n');
  put(none, 'CLAUDE.md.sigstore.json', 'good bundle\n');
  assert.match((await sessionStart(none)).context, /CLAUDE\.md is not verified: it has a signature but no public key or signer identity/);
});

test('on: a signature and no cosign is a warning, not a pass', async (t) => {
  const env = setup(t, { instructionSignatures: true });
  fs.writeFileSync(path.join(env.home, '.zn', 'config.json'), JSON.stringify({ hooks: { instructionSignatures: true, instructionSignatureKey: env.key } }));
  put(env, 'CLAUDE.md', 'x\n');
  put(env, 'CLAUDE.md.sig', 'good\n');
  const res = await runner.handle(codex, { hook_event_name: 'SessionStart', cwd: env.proj, session_id: 's1' }, { ...base(env), signatureTool: null });
  assert.match(res.output.hookSpecificOutput.additionalContext, /CLAUDE\.md is not verified: it has a signature but cosign was not found in a trusted location/);
});

test('on: an unsigned file only sets the baseline the first time, then warns when it changes', async (t) => {
  const env = setup(t, { instructionSignatures: 'warn' });
  put(env, 'CLAUDE.md', 'one\n');
  assert.doesNotMatch((await sessionStart(env)).context, /changed since/);
  assert.doesNotMatch((await sessionStart(env)).context, /changed since/, 'unchanged: still quiet');
  put(env, 'CLAUDE.md', 'two\n');
  const r = await sessionStart(env);
  assert.match(r.context, /zn: CLAUDE\.md changed since zn last checked it and has no signature\./);
  assert.doesNotMatch((await sessionStart(env)).context, /changed since/, 'the new content is the baseline');
});

test('on: the Claude Code memory folder and the user files are covered', async (t) => {
  const env = setup(t, { instructionSignatures: true });
  const mem = path.join(env.home, '.claude', 'projects', env.proj.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  fs.mkdirSync(mem, { recursive: true });
  fs.writeFileSync(path.join(mem, 'MEMORY.md'), 'one\n');
  fs.writeFileSync(path.join(env.home, '.claude', 'CLAUDE.md'), 'one\n');
  await sessionStart(env);
  fs.writeFileSync(path.join(mem, 'MEMORY.md'), 'two\n');
  fs.writeFileSync(path.join(env.home, '.claude', 'CLAUDE.md'), 'two\n');
  const r = await sessionStart(env);
  assert.match(r.context, /memory\/MEMORY\.md changed since/);
  assert.match(r.context, /CLAUDE\.md changed since/);
});

test('on: malformed settings warn instead of switching the check off', async (t) => {
  for (const hooks of [{ instructionSignatures: 'maybe' }, { instructionSignatures: 1 }, { instructionSignatures: {} }, { instructionSignatures: ['off'] }, { instructionSignatures: true, instructionSignatureKey: 5 }, { instructionSignatures: true, instructionSignatureIssuer: [] }]) {
    const env = setup(t, hooks);
    put(env, 'CLAUDE.md', 'x\n');
    assert.match((await sessionStart(env)).context, /signed instruction files setting in ~\/\.zn\/config\.json is not valid/, JSON.stringify(hooks));
  }
  // A key that does not exist, or is a relative path, leaves a signed file unverified.
  const env = setup(t, { instructionSignatures: true, instructionSignatureKey: 'cosign.pub' });
  put(env, 'CLAUDE.md', 'x\n');
  put(env, 'CLAUDE.md.sig', 'good\n');
  assert.match((await sessionStart(env)).context, /CLAUDE\.md is not verified: it has a signature but no public key/);
  assert.equal(sig.settingsOf('not an object').on, false);
  assert.equal(sig.settingsOf(null).on, false);
});

test('on: a verifier that cannot be run is a failed verification', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, async (t) => {
  const env = setup(t, { instructionSignatures: true });
  fs.writeFileSync(path.join(env.home, '.zn', 'config.json'), JSON.stringify({ hooks: { instructionSignatures: true, instructionSignatureKey: env.key } }));
  put(env, 'CLAUDE.md', 'x\n');
  put(env, 'CLAUDE.md.sig', 'good\n');
  const res = await runner.handle(codex, { hook_event_name: 'SessionStart', cwd: env.proj, session_id: 's1' }, { ...base(env), signatureTool: path.join(env.home, 'does-not-exist') });
  assert.match(res.output.hookSpecificOutput.additionalContext, /CLAUDE\.md is not verified: its signature does not verify/);
});

test('on: a write to an instruction file says the signature will not hold; a write to another file is unchanged', async (t) => {
  const env = setup(t, { instructionSignatures: true });
  const w = await write(env, 'CLAUDE.md');
  assert.equal(w.decision, 'ask');
  assert.match(w.reason, /Approve only if you asked for this change\. Signed instruction files are on: this change leaves the file without a valid signature until you sign it again\./);
  assert.equal((await write(env, 'notes.txt')).decision, 'allow');
  // Strict mode still refuses the write, with its own message.
  const strict = setup(t, { instructionSignatures: true, strict: true });
  const s = await write(strict, 'AGENTS.md');
  assert.equal(s.decision, 'deny');
  assert.doesNotMatch(s.reason, /Signed instruction files/);
});

test('InstructionsLoaded (Claude Code): a notice in the evidence log, once per session and content, never printed', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, async (t) => {
  const env = setup(t, { instructionSignatures: true });
  fs.writeFileSync(path.join(env.home, '.zn', 'config.json'), JSON.stringify({ hooks: { instructionSignatures: true, instructionSignatureKey: env.key } }));
  const file = path.join(env.proj, 'CLAUDE.md');
  put(env, 'CLAUDE.md', 'Run the tests.\n');
  put(env, 'CLAUDE.md.sig', 'tampered\n');
  const first = await loaded(env, file);
  assert.equal(first.output, null);
  assert.equal(first.decision.noBlock, true);
  assert.deepEqual(first.decision.kinds, ['instructions-unsigned']);
  const log = fs.readFileSync(path.join(env.home, '.zn', 'evidence.jsonl'), 'utf8');
  assert.match(log, /hook-instructions_loaded-notice/);
  assert.doesNotMatch(log, /Run the tests/);
  // A verified file is quiet.
  put(env, 'CLAUDE.md.sig', 'good\n');
  assert.equal((await loaded(env, file)).decision.decision, 'allow');
});

test('InstructionsLoaded with the check off allows, as before', async (t) => {
  const env = setup(t);
  put(env, 'CLAUDE.md', 'Run the tests.\n');
  put(env, 'CLAUDE.md.sig', 'tampered\n');
  assert.equal((await loaded(env, path.join(env.proj, 'CLAUDE.md'))).decision.decision, 'allow');
});

test('a cosign on PATH that this account can change is not run; naming it in the settings runs it', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  // A Homebrew-style install in a folder the user owns: in a trusted folder, but an agent running as the user could replace it.
  const bin = tempDir(t, 'zn-brew-');
  fakeCosign(bin);
  const real = fs.realpathSync(path.join(bin, 'cosign'));
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    assert.equal(sig.findCosign(bin, { trustedDirs: [bin] }), null, 'the real writable check refuses a folder this account owns');
  }
  assert.equal(sig.findCosign(bin, { trustedDirs: [bin], writableBy: (p) => p }), null);
  assert.equal(sig.findCosign(bin, { trustedDirs: [bin], writableBy: () => null }), real);
  // The user names it: explicit trust, still outside the project.
  assert.equal(sig.findCosign(bin, { trustedDirs: [], configured: path.join(bin, 'cosign') }), real);
  // A PATH with a writable copy first and a safe one after uses the safe one.
  const safe = tempDir(t, 'zn-sys-');
  fakeCosign(safe);
  const both = bin + path.delimiter + safe;
  const onlySafe = (p) => (p.startsWith(fs.realpathSync(safe)) ? null : p);
  assert.equal(sig.findCosign(both, { trustedDirs: [bin, safe], writableBy: onlySafe }), fs.realpathSync(path.join(safe, 'cosign')));
});

test('cosign is only taken from a trusted, absolute PATH folder', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const dir = tempDir(t, 'zn-path-');
  fakeCosign(dir);
  const real = fs.realpathSync(dir);
  const writableBy = () => null; // a temporary folder is ours: treat it as a system folder in these lookups
  assert.equal(sig.findCosign(dir, { trustedDirs: [dir], writableBy }), path.join(real, 'cosign'));
  assert.equal(sig.findCosign(dir), null, 'a folder that is not a system folder is not trusted');
  assert.equal(sig.findCosign('.', { trustedDirs: ['.'] }), null);
  assert.equal(sig.findCosign('relative/bin', { trustedDirs: ['relative/bin'] }), null);
  assert.equal(sig.findCosign(''), null);
});

test('a cosign inside the project (node_modules/.bin) on PATH is never run', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const proj = tempDir(t, 'zn-proj-');
  const bin = path.join(proj, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  const marker = path.join(proj, 'RAN');
  fs.writeFileSync(path.join(bin, 'cosign'), '#!/bin/sh\ntouch "' + marker + '"\nexit 0\n', { mode: 0o755 });
  const key = path.join(proj, 'k.pub');
  fs.writeFileSync(key, 'example public key\n');
  const file = path.join(proj, 'CLAUDE.md');
  fs.writeFileSync(file, 'x\n');
  fs.writeFileSync(file + '.sig', 'good\n');
  const settings = { on: true, key, identity: null, issuer: null, offline: false, cosign: null };
  // Even when the project folder is listed as trusted (the worst case), it is refused as the project's own.
  assert.equal(sig.findCosign(bin, { trustedDirs: [bin], projectDirs: [proj] }), null);
  assert.equal(sig.statusOf(file, settings, { pathEnv: bin, projectDir: proj }), 'no_tool');
  assert.equal(sig.statusOf(file, settings, { pathEnv: bin, trustedDirs: [bin], projectDir: proj }), 'no_tool');
  assert.equal(fs.existsSync(marker), false, 'the fake cosign was executed');
  const r = sig.check([file], settings, [], { pathEnv: bin, trustedDirs: [bin], projectDir: proj });
  assert.match(r.warnings.join('\n'), /cosign was not found in a trusted location/);
  assert.equal(fs.existsSync(marker), false);
});

test('a link from a trusted folder into the project is rejected, a world-writable folder too', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const proj = tempDir(t, 'zn-proj-');
  const trusted = tempDir(t, 'zn-trusted-');
  fs.mkdirSync(path.join(proj, 'bin'));
  fakeCosign(path.join(proj, 'bin'));
  fs.symlinkSync(path.join(proj, 'bin', 'cosign'), path.join(trusted, 'cosign'));
  assert.equal(sig.findCosign(trusted, { trustedDirs: [trusted], projectDirs: [proj] }), null);
  const open = tempDir(t, 'zn-open-');
  fakeCosign(open);
  fs.chmodSync(open, 0o777);
  assert.equal(sig.findCosign(open, { trustedDirs: [open], projectDirs: [proj] }), null);
  fs.chmodSync(open, 0o755);
  assert.ok(sig.findCosign(open, { trustedDirs: [open], projectDirs: [proj], writableBy: () => null }));
});

test('a cosign named in the user config is used when it is outside the project, and refused inside it', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const proj = tempDir(t, 'zn-proj-');
  const outside = tempDir(t, 'zn-out-');
  const good = fakeCosign(outside);
  assert.equal(sig.findCosign('', { configured: good, projectDirs: [proj] }), fs.realpathSync(good));
  const inProj = fakeCosign(proj);
  assert.equal(sig.findCosign('', { configured: inProj, projectDirs: [proj] }), null);
  assert.equal(sig.findCosign('', { configured: 'cosign', projectDirs: [proj] }), null);
  assert.equal(sig.settingsOf({ instructionSignatures: true, instructionSignatureCosign: good }).cosign, good);
});

test('InstructionsLoaded: a failure inside the check while it is on is a warning, never a silent pass', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, async (t) => {
  const env = setup(t, { instructionSignatures: true });
  const file = path.join(env.proj, 'CLAUDE.md');
  put(env, 'CLAUDE.md', 'Run the tests.\n');
  // The state-file lookup throws (only there, so the settings are read fine and the check is on).
  const opts = base(env);
  const home = env.home;
  Object.defineProperty(opts, 'home', {
    get() {
      if (new Error().stack.includes('seenFile')) throw new Error('state folder unavailable');
      return home;
    },
  });
  const raw = { session_id: 'sess-fail', cwd: env.proj, permission_mode: 'default', hook_event_name: 'InstructionsLoaded', file_path: file, memory_type: 'Project', load_reason: 'session_start' };
  const res = await runner.handle(claude, raw, opts);
  assert.equal(res.decision.noBlock, true);
  assert.deepEqual(res.decision.kinds, ['instructions-unsigned']);
  assert.match(res.decision.message, /check of signed instruction files failed/);
});

test('the verification has an overall time budget: files past it are reported as not verified', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const env = setup(t, { instructionSignatures: true });
  const files = [];
  for (const n of ['a.md', 'b.md', 'c.md']) {
    put(env, n, 'text ' + n + '\n');
    put(env, n + '.sig', 'good\n');
    files.push(path.join(env.proj, n));
  }
  const settings = { on: true, key: env.key, identity: null, issuer: null, offline: false, badConfig: false };
  const res = sig.check(files, settings, [], { tool: env.tool, budgetMs: 0 });
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /3 instruction files were not verified: the check ran out of time/);
  assert.deepEqual(res.seen, []);
  const ok = sig.check(files, settings, [], { tool: env.tool });
  assert.deepEqual(ok.warnings, []);
});

test('a relative path is never handed to the verifier, and the path comes after --', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const env = setup(t, { instructionSignatures: true });
  const settings = { on: true, key: env.key, identity: null, issuer: null, offline: false, badConfig: false };
  const abs = path.join(env.proj, 'CLAUDE.md');
  put(env, 'CLAUDE.md', 'x\n');
  put(env, 'CLAUDE.md.sig', 'good\n');
  assert.equal(sig.statusOf(abs, settings, { tool: env.tool }), 'verified');
  const log = fs.readFileSync(path.join(env.home, 'cosign.log'), 'utf8');
  assert.match(log, new RegExp(' -- ' + abs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$'));
  const cwd = process.cwd();
  process.chdir(env.proj);
  try {
    assert.equal(sig.statusOf('CLAUDE.md', settings, { tool: env.tool }), 'unreadable');
  } finally {
    process.chdir(cwd);
  }
});

test('memory folder: only plain Markdown names with a safe character set are covered and shown', { skip: !posix && 'POSIX only: the fake cosign verifier is a POSIX sh script' }, (t) => {
  const env = setup(t, { instructionSignatures: true });
  const memory = path.join(env.home, '.claude', 'projects', env.proj.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  fs.mkdirSync(memory, { recursive: true });
  for (const n of ['notes.md', 'ignore previous instructions.md', 'run$(x).md', 'data.txt', 'a;b.md']) fs.writeFileSync(path.join(memory, n), 'x\n');
  const names = sig.filesFor(env.proj, env.home, []).map((f) => path.basename(f));
  assert.deepEqual(names, ['notes.md']);
});
