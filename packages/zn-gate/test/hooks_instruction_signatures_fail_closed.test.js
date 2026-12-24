'use strict';

// Hardening of the opt-in signed instruction and memory files check (lib/instruction-signatures.js): every case where the
// check could silently be off or skip a file now says so. Fictitious files, a stub `cosign`, throwaway folders.

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const runner = require('../lib/hooks/runner');
const sig = require('../lib/instruction-signatures');
const stats = require('../lib/stats');
const { getAdapter } = require('../lib/agents');
const { createFakeVault } = require('./helpers/fake_vault');
const fakeEngine = require('./helpers/fake_engine');
const { tempDir } = require('./helpers/tmp');

const claude = getAdapter('claude-code');
const codex = getAdapter('codex');
const posix = process.platform !== 'win32';
const isRoot = posix && typeof process.getuid === 'function' && process.getuid() === 0;

function fakeCosign(dir) {
  const bin = path.join(dir, 'cosign');
  fs.writeFileSync(bin, [
    '#!/bin/sh',
    'for last; do :; done',
    'for s in "$last.sig"; do [ -f "$s" ] && grep -q good "$s" && exit 0; done',
    'exit 1',
  ].join('\n') + '\n', { mode: 0o755 });
  return bin;
}

const HOOKS_ON = (key) => ({ instructionSignatures: 'warn', instructionSignatureKey: key });

function setup(t, rawConfig) {
  const home = tempDir(t, 'zn-sigfc-');
  const proj = path.join(home, 'proj');
  fs.mkdirSync(proj);
  const key = path.join(home, 'cosign.pub');
  fs.writeFileSync(key, 'example public key\n');
  fs.mkdirSync(path.join(home, '.zn'));
  const cfg = rawConfig === undefined ? JSON.stringify({ hooks: HOOKS_ON(key) }) : typeof rawConfig === 'function' ? rawConfig(key) : rawConfig;
  if (cfg !== null) fs.writeFileSync(path.join(home, '.zn', 'config.json'), cfg);
  return { home, proj, key, tool: posix ? fakeCosign(home) : null };
}

const opts = (env, extra) => ({ engine: fakeEngine, vault: createFakeVault(), failMode: 'open', znRunPrefix: 'zn run --', home: env.home, signatureTool: env.tool, ...extra });

let sid = 0;
async function sessionStart(env, extra) {
  sid += 1;
  const res = await runner.handle(codex, { hook_event_name: 'SessionStart', cwd: env.proj, session_id: 'fc' + sid }, opts(env, extra));
  const o = res.output && res.output.hookSpecificOutput;
  return o ? o.additionalContext : '';
}
async function loaded(env, file, extra) {
  sid += 1;
  const raw = { session_id: 'fcl-' + sid, cwd: env.proj, permission_mode: 'default', hook_event_name: 'InstructionsLoaded', file_path: file, memory_type: 'Project', load_reason: 'session_start' };
  return runner.handle(claude, raw, opts(env, extra));
}
const put = (env, name, text) => fs.writeFileSync(path.join(env.proj, name), text);

// ---- 1. the baseline does not follow ZN_HOME ----

test('the baseline and the user-level files sit with the account home, not where ZN_HOME points', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const env = setup(t);
  const a = path.join(env.home, 'zn-a');
  const b = path.join(env.home, 'zn-b');
  fs.mkdirSync(path.join(env.home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(env.home, '.claude', 'CLAUDE.md'), 'user level\n');
  fs.writeFileSync(path.join(env.home, '.claude', 'CLAUDE.md.sig'), 'bad\n');
  stats._useRealHome(() => env.home);
  const saved = process.env.ZN_HOME;
  t.after(() => { stats._useRealHome(null); if (saved === undefined) delete process.env.ZN_HOME; else process.env.ZN_HOME = saved; });
  put(env, 'CLAUDE.md', 'one\n');
  const noHome = (extra) => ({ ...opts(env, extra), home: undefined });
  process.env.ZN_HOME = a;
  sid += 1;
  const r1 = await runner.handle(codex, { hook_event_name: 'SessionStart', cwd: env.proj, session_id: 'z1' }, noHome());
  const c1 = r1.output.hookSpecificOutput.additionalContext;
  // the user-level file under the account home is checked (it was missed before: the folder was one level too deep)
  assert.match(c1, /CLAUDE\.md is not verified: its signature does not verify/);
  assert.ok(fs.existsSync(path.join(env.home, '.zn', 'state', 'instruction-signatures.json')));
  assert.ok(!fs.existsSync(path.join(a, 'state')), 'nothing is written where ZN_HOME points');
  // a changed unsigned file is reported in a session whose ZN_HOME is another, fresh folder
  put(env, 'CLAUDE.md', 'two\n');
  process.env.ZN_HOME = b;
  const r2 = await runner.handle(codex, { hook_event_name: 'SessionStart', cwd: env.proj, session_id: 'z2' }, noHome());
  assert.match(r2.output.hookSpecificOutput.additionalContext, /CLAUDE\.md changed since zn last checked it/);
  assert.ok(!fs.existsSync(path.join(b, 'state')));
});

// ---- 1b. the baseline cannot be read or written ----

test('a corrupt, emptied or unusable baseline is a warning, not a silent new start', async (t) => {
  for (const bad of ['{not json', '', '{"a":1}', 'null']) {
    const env = setup(t);
    put(env, 'CLAUDE.md', 'one\n');
    await sessionStart(env);
    const file = path.join(env.home, '.zn', 'state', 'instruction-signatures.json');
    assert.ok(fs.existsSync(file));
    fs.writeFileSync(file, bad);
    put(env, 'CLAUDE.md', 'two\n');
    const ctx = await sessionStart(env);
    assert.match(ctx, /could not be read, so a change to those files since the last check may not be noticed/, JSON.stringify(bad));
    // the record is rewritten, so the next session is quiet again
    assert.doesNotMatch(await sessionStart(env), /could not be read/);
  }
});

test('a baseline that cannot be written is a warning', { skip: (!posix || isRoot) && 'POSIX only: and not as root: a read-only folder needs POSIX modes' }, async (t) => {
  const env = setup(t);
  put(env, 'CLAUDE.md', 'one\n');
  const state = path.join(env.home, '.zn', 'state');
  fs.mkdirSync(state, { recursive: true });
  fs.chmodSync(state, 0o500);
  let ctx;
  try { ctx = await sessionStart(env); } finally { fs.chmodSync(state, 0o700); }
  assert.match(ctx, /could not be saved, so a change to those files may not be noticed in a later session/);
  assert.doesNotMatch(await sessionStart(env), /could not be saved/);
});

// ---- 2. a config that exists and cannot be used ----

test('a config file that exists and cannot be used does not switch the check off', async (t) => {
  const cases = {
    'invalid JSON': '{"hooks": ',
    'empty file': '',
    'an array': '[]',
    'null': 'null',
    'a number': '5',
    'hooks is a string': '{"hooks": "on"}',
    'hooks is null': '{"hooks": null}',
    'hooks is an array': '{"hooks": []}',
  };
  for (const [name, raw] of Object.entries(cases)) {
    const env = setup(t, raw);
    put(env, 'CLAUDE.md', 'one\n');
    const ctx = await sessionStart(env);
    assert.match(ctx, /config file \(~\/\.zn\/config\.json\) exists but cannot be used/, name);
    assert.match(ctx, /default settings/, name);
  }
  // the reasons
  assert.match(await sessionStart(setup(t, '{"hooks": ')), /\(it is not valid JSON\)/);
  assert.match(await sessionStart(setup(t, '[]')), /\(it is not a JSON object\)/);
  assert.match(await sessionStart(setup(t, '{"hooks": "on"}')), /\(its "hooks" setting is not an object\)/);
});

test('config.json that is a folder: the check warns', async (t) => {
  const env = setup(t, null);
  fs.mkdirSync(path.join(env.home, '.zn', 'config.json'));
  put(env, 'CLAUDE.md', 'one\n');
  assert.match(await sessionStart(env), /\(it could not be read\)/);
});

test('an unreadable config.json warns', { skip: (!posix || isRoot) && 'POSIX only: and not as root: a read-only folder needs POSIX modes' }, async (t) => {
  const env = setup(t);
  const f = path.join(env.home, '.zn', 'config.json');
  fs.chmodSync(f, 0);
  put(env, 'CLAUDE.md', 'one\n');
  let ctx;
  try { ctx = await sessionStart(env); } finally { fs.chmodSync(f, 0o600); }
  assert.match(ctx, /\(it could not be read\)/);
});

test('with an unusable config the default check still catches an unsigned change and a signature it cannot verify', async (t) => {
  const env = setup(t, '{bad');
  put(env, 'CLAUDE.md', 'one\n');
  await sessionStart(env);
  put(env, 'CLAUDE.md', 'two\n');
  assert.match(await sessionStart(env), /CLAUDE\.md changed since zn last checked it/);
  put(env, 'CLAUDE.md.sig', 'good\n');
  assert.match(await sessionStart(env), /no public key or signer identity is set/);
});

test('an absent config file is still "off", and a leading BOM is ignored', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const off = setup(t, null);
  put(off, 'CLAUDE.md', 'one\n');
  put(off, 'CLAUDE.md.sig', 'bad\n');
  assert.doesNotMatch(await sessionStart(off), /zn: .*(config|verified)/);
  const bom = setup(t, (key) => '\uFEFF' + JSON.stringify({ hooks: HOOKS_ON(key) }));
  put(bom, 'CLAUDE.md', 'one\n');
  put(bom, 'CLAUDE.md.sig', 'bad\n');
  const ctx = await sessionStart(bom);
  assert.match(ctx, /CLAUDE\.md is not verified: its signature does not verify/);
  assert.doesNotMatch(ctx, /cannot be used/);
});

test('the other hook settings read a config with a leading BOM too: deny is honoured', async (t) => {
  const env = setup(t, (key) => '\uFEFF' + JSON.stringify({ hooks: { ...HOOKS_ON(key), agentInstructionWrites: 'deny' } }));
  const res = await runner.handle(claude, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(env.proj, 'CLAUDE.md'), content: 'x' }, cwd: env.proj, session_id: 'w' }, opts(env));
  const o = res.output && res.output.hookSpecificOutput;
  assert.equal(o && o.permissionDecision, 'deny');
});

test('a BOM config with the signature setting and a deny setting: both are honoured', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const env = setup(t, (key) => '\uFEFF' + JSON.stringify({ hooks: { ...HOOKS_ON(key), agentInstructionWrites: 'deny' } }));
  put(env, 'CLAUDE.md', 'one\n');
  put(env, 'CLAUDE.md.sig', 'bad\n');
  assert.match(await sessionStart(env), /CLAUDE\.md is not verified: its signature does not verify/);
  const res = await runner.handle(claude, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(env.proj, 'CLAUDE.md'), content: 'x' }, cwd: env.proj, session_id: 'w2' }, opts(env));
  assert.equal(res.output.hookSpecificOutput.permissionDecision, 'deny');
});

// ---- 3. files over 1 MiB ----

test('a file over 1 MiB is reported, with or without a signature', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const env = setup(t);
  put(env, 'CLAUDE.md', 'x'.repeat(1024 * 1024 + 1));
  const unsigned = await sessionStart(env);
  assert.match(unsigned, /CLAUDE\.md is not verified: it is larger than 1 MiB, so zn did not check it/);
  put(env, 'CLAUDE.md.sig', 'bad\n');
  assert.match(await sessionStart(env), /larger than 1 MiB/);
  // exactly 1 MiB is still checked
  put(env, 'CLAUDE.md', 'x'.repeat(1024 * 1024));
  put(env, 'CLAUDE.md.sig', 'good\n');
  assert.doesNotMatch(await sessionStart(env), /zn: /);
});

test('InstructionsLoaded: a large file and a relative path are reported', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const env = setup(t);
  put(env, 'CLAUDE.md', 'x'.repeat(1024 * 1024 + 1));
  const big = await loaded(env, path.join(env.proj, 'CLAUDE.md'));
  assert.deepEqual(big.decision.kinds, ['instructions-unsigned']);
  assert.match(big.decision.message, /larger than 1 MiB/);
  const rel = await loaded(env, 'CLAUDE.md');
  assert.deepEqual(rel.decision.kinds, ['instructions-unsigned']);
  assert.match(rel.decision.message, /path zn cannot resolve/);
  // with the check off nothing changes
  const off = setup(t, null);
  assert.equal((await loaded(off, 'CLAUDE.md')).decision.decision, 'allow');
});

// ---- 4. the cap ----

test('user-level files are checked before memory files, and reaching the cap is reported', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const env = setup(t);
  fs.mkdirSync(path.join(env.home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(env.home, '.codex', 'AGENTS.md'), 'user level\n');
  fs.writeFileSync(path.join(env.home, '.codex', 'AGENTS.md.sig'), 'bad\n');
  const mem = path.join(env.home, '.claude', 'projects', env.proj.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  fs.mkdirSync(mem, { recursive: true });
  for (let i = 0; i < 70; i++) fs.writeFileSync(path.join(mem, 'm' + String(i).padStart(2, '0') + '.md'), 'note ' + i + '\n');
  const files = sig.filesFor(env.proj, env.home, ['CLAUDE.md']);
  assert.equal(files[0], path.join(env.home, '.codex', 'AGENTS.md'));
  assert.ok(files.length > 64);
  const ctx = await sessionStart(env);
  assert.match(ctx, /AGENTS\.md is not verified: its signature does not verify/);
  assert.match(ctx, /at most 64 instruction files per run and there are more here/);
  // fewer than the cap: no cap warning
  const small = setup(t);
  put(small, 'CLAUDE.md', 'one\n');
  assert.doesNotMatch(await sessionStart(small), /at most 64/);
});

// ---- 5. low severity ----

test('more than five warnings: a line says how many were left out', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, async (t) => {
  const env = setup(t);
  for (const n of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', 'MEMORY.md', 'SOUL.md', '.cursorrules', '.windsurfrules']) {
    put(env, n, 'x\n');
    put(env, n + '.sig', 'bad\n');
  }
  const ctx = await sessionStart(env);
  assert.match(ctx, /zn: 2 more warnings not shown\./);
});

test('a cosign that ignores SIGTERM is stopped at the time limit', { skip: !posix && 'POSIX only: the fake cosign verifier and file modes need POSIX sh' }, (t) => {
  const dir = tempDir(t, 'zn-slow-');
  const tool = path.join(dir, 'cosign');
  fs.writeFileSync(tool, '#!/bin/sh\ntrap "" TERM\nsleep 20\n', { mode: 0o755 });
  const file = path.join(dir, 'CLAUDE.md');
  fs.writeFileSync(file, 'x\n');
  fs.writeFileSync(file + '.sig', 'good\n');
  const key = path.join(dir, 'k.pub');
  fs.writeFileSync(key, 'k\n');
  const t0 = Date.now();
  const status = sig.statusOf(file, sig.settingsOf({ instructionSignatures: true, instructionSignatureKey: key }), { tool, deadline: Date.now() + 400 });
  assert.equal(status, 'failed');
  assert.ok(Date.now() - t0 < 5000, 'took ' + (Date.now() - t0) + ' ms');
});
