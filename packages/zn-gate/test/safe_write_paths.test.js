'use strict';
// zn writes its own state files (config, stats, hook state, request log, audit log, evidence log) with one rule: a link
// or a special file planted at the name of a state file or of its temporary file never makes zn write somewhere else, and
// a named pipe (FIFO) never makes zn wait. Values are fictitious; the "victim" is a file outside the state folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const safe = require('../lib/safe-write');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const posix = process.platform === 'win32' ? { skip: 'links and pipes are POSIX' } : {};
const ORIGINAL = 'VICTIM-ORIGINAL\n';

function setup(t) {
  const base = tempDir(t, 'zn-safe-write-');
  const home = path.join(base, 'state');
  fs.mkdirSync(home, { recursive: true });
  const victim = path.join(base, 'victim.txt');
  fs.writeFileSync(victim, ORIGINAL);
  return { base, home, victim };
}

const intact = (victim) => assert.equal(fs.readFileSync(victim, 'utf8'), ORIGINAL, 'the victim file was changed');

function mkfifo(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return spawnSync('mkfifo', [file]).status === 0;
}

// Runs code in a child process (a pipe that is opened for reading would block it): it must end well within 2 s.
function child(home, code, extraEnv) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['-e', code], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home, ZN_STATS: 'on', ...(extraEnv || {}) },
    encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL',
  });
  assert.ok(!r.error, 'did not finish: ' + (r.error && r.error.code));
  assert.ok(Date.now() - started < 4000, 'took too long: ' + (Date.now() - started) + ' ms');
  return r;
}

function cli(home, args) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, ZN_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: '1' }, encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL',
  });
  assert.ok(!r.error, 'did not finish: ' + (r.error && r.error.code));
  assert.ok(Date.now() - started < 4000, 'took too long: ' + (Date.now() - started) + ' ms');
  return r;
}

/* ---------------------------- the shared helper ---------------------------- */

test('writeFileAtomic writes a regular file 0600 and leaves no temporary file', posix, (t) => {
  const { home } = setup(t);
  const file = path.join(home, 'a.json');
  safe.writeFileAtomic(file, '{"a":1}');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  safe.writeFileAtomic(file, '{"a":2}');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}');
  assert.deepEqual(fs.readdirSync(home), ['a.json']);
});

test('writeFileAtomic refuses a link or a pipe at the name and leaves the victim alone', posix, (t) => {
  const { home, victim } = setup(t);
  const link = path.join(home, 'a.json');
  fs.symlinkSync(victim, link);
  assert.throws(() => safe.writeFileAtomic(link, 'x'), (e) => e.code === 'ELINK' && /is a link/.test(e.message));
  intact(victim);
  fs.unlinkSync(link);
  if (!mkfifo(link)) return t.skip('mkfifo not available');
  assert.throws(() => safe.writeFileAtomic(link, 'x'), (e) => e.code === 'ENOTREG' && /not a regular file/.test(e.message));
  assert.deepEqual(fs.readdirSync(home), ['a.json']);
});

test('writeFileAtomic with replaceSpecial replaces the link itself, never what it points to', posix, (t) => {
  const { home, victim } = setup(t);
  const link = path.join(home, 'a.json');
  fs.symlinkSync(victim, link);
  safe.writeFileAtomic(link, 'new', { replaceSpecial: true });
  intact(victim);
  assert.equal(fs.lstatSync(link).isFile(), true);
  assert.equal(fs.readFileSync(link, 'utf8'), 'new');
});

test('writeFileAtomic does not write through a hard link to another file', posix, (t) => {
  const { home, victim } = setup(t);
  const hard = path.join(home, 'a.json');
  fs.linkSync(victim, hard);
  safe.writeFileAtomic(hard, 'new');
  intact(victim);
  assert.equal(fs.readFileSync(hard, 'utf8'), 'new');
});

test('the old predictable temporary names are not used: a link planted there is never written', posix, (t) => {
  const { home, victim } = setup(t);
  const file = path.join(home, 'a.json');
  for (const name of ['a.json.' + process.pid + '.tmp', '.a.json.' + process.pid + '.zn-tmp']) fs.symlinkSync(victim, path.join(home, name));
  safe.writeFileAtomic(file, 'new');
  intact(victim);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
});

test('appendLineSafe appends to a regular file and refuses a link, a hard link or a pipe', posix, (t) => {
  const { home, victim } = setup(t);
  const file = path.join(home, 'requests.jsonl');
  safe.appendLineSafe(file, 'one\n');
  safe.appendLineSafe(file, 'two\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\n');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.unlinkSync(file);
  fs.symlinkSync(victim, file);
  assert.throws(() => safe.appendLineSafe(file, 'x\n'), (e) => e.code === 'ELINK');
  intact(victim);
  fs.unlinkSync(file);
  fs.linkSync(victim, file);
  assert.throws(() => safe.appendLineSafe(file, 'x\n'), (e) => e.code === 'ELINK' && /more than one name/.test(e.message));
  intact(victim);
  fs.unlinkSync(file);
  if (!mkfifo(file)) return t.skip('mkfifo not available');
  assert.throws(() => safe.appendLineSafe(file, 'x\n'), (e) => e.code === 'ENOTREG');
});

// Runs on Windows too: NTFS has hard links, and the single-name rule applies there as well.
test('appendLineSafe refuses a hard link at requests.jsonl on every platform', (t) => {
  const { home, victim } = setup(t);
  const file = path.join(home, 'requests.jsonl');
  try { fs.linkSync(victim, file); } catch (e) { return t.skip('hard links are not supported here (' + e.code + ')'); }
  assert.throws(() => safe.appendLineSafe(file, 'x\n'), (e) => e.code === 'ELINK' && /more than one name/.test(e.message));
  intact(victim);
  fs.unlinkSync(file);
  safe.appendLineSafe(file, 'one\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\n');
  intact(victim);
});

test('readRegularText reads through a link to a regular file and refuses a pipe or a folder', posix, (t) => {
  const { home, victim } = setup(t);
  const link = path.join(home, 'l.json');
  fs.symlinkSync(victim, link);
  assert.equal(safe.readRegularText(link), ORIGINAL);
  assert.throws(() => safe.readRegularText(home), (e) => e.code === 'EISDIR');
  if (!mkfifo(path.join(home, 'p'))) return t.skip('mkfifo not available');
  assert.throws(() => safe.readRegularText(path.join(home, 'p')), (e) => e.code === 'ENOTREG');
});

/* ----------------- config.json (stats share, cloud key) and stats.json ----------------- */

test('stats share on: a link planted at config.json or at its temporary name leaves the victim intact', posix, (t) => {
  const { home, victim } = setup(t);
  fs.symlinkSync(victim, path.join(home, 'config.json.' + process.pid + '.tmp'));
  fs.symlinkSync(victim, path.join(home, 'config.json'));
  const r = child(home, "try { require('./lib/stats-share').setShare(true); console.log('written'); } catch (e) { console.log('refused: ' + e.message); }");
  intact(victim);
  assert.match(r.stdout, /refused: .*config\.json exists but zn-gate cannot use it \(the file is not valid JSON\)/);
  assert.equal(fs.lstatSync(path.join(home, 'config.json')).isSymbolicLink(), true);
});

test('stats share on: a link at config.json to a valid settings file is refused and leaves it intact', posix, (t) => {
  const { base, home } = setup(t);
  const target = path.join(base, 'other-settings.json');
  fs.writeFileSync(target, '{"stats":{"share":false}}\n');
  fs.symlinkSync(target, path.join(home, 'config.json'));
  const r = child(home, "try { require('./lib/stats-share').setShare(true); console.log('written'); } catch (e) { console.log('refused: ' + e.message); }");
  assert.equal(fs.readFileSync(target, 'utf8'), '{"stats":{"share":false}}\n');
  assert.match(r.stdout, /refused: .*config\.json is a link/);
  assert.equal(fs.lstatSync(path.join(home, 'config.json')).isSymbolicLink(), true);
});

test('stats share on: a hard link at config.json to a file that is not settings is refused and leaves it intact', posix, (t) => {
  const { home, victim } = setup(t);
  fs.linkSync(victim, path.join(home, 'config.json'));
  const r = child(home, "try { require('./lib/stats-share').setShare(true); console.log('written'); } catch (e) { console.log('refused: ' + e.message); }");
  intact(victim);
  assert.match(r.stdout, /refused: .*config\.json exists but zn-gate cannot use it \(the file is not valid JSON\)/);
});

test('stats share on: a hard link at config.json to a settings file leaves the other name intact and the config is written', posix, (t) => {
  const { base, home } = setup(t);
  const other = path.join(base, 'other-settings.json');
  fs.writeFileSync(other, '{"stats":{"share":false}}\n');
  fs.linkSync(other, path.join(home, 'config.json'));
  const r = child(home, "require('./lib/stats-share').setShare(true); console.log('written');");
  assert.equal(fs.readFileSync(other, 'utf8'), '{"stats":{"share":false}}\n');
  assert.match(r.stdout, /written/);
  assert.match(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), /"share": true/);
});

test('stats share on: a pipe at config.json fails at once with a clear message', posix, (t) => {
  const { home } = setup(t);
  if (!mkfifo(path.join(home, 'config.json'))) return t.skip('mkfifo not available');
  const r = child(home, "try { require('./lib/stats-share').setShare(true); console.log('written'); } catch (e) { console.log('refused: ' + e.message); }");
  assert.match(r.stdout, /refused: .*config\.json exists but zn-gate cannot use it \(it is not a regular file\)/);
});

test('stats share on: the normal path still writes the config', posix, (t) => {
  const { home } = setup(t);
  child(home, "require('./lib/stats-share').setShare(true);");
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(cfg.stats.share, true);
  assert.deepEqual(fs.readdirSync(home), ['config.json']);
});

test('cloud key marker: a link at config.json is refused and the victim is intact', posix, (t) => {
  const { home, base } = setup(t);
  const target = path.join(base, 'real-config.json');
  const content = JSON.stringify({ cloud: { store: 'vault', connectedAt: '2026-01-01T00:00:00.000Z' } });
  fs.writeFileSync(target, content);
  fs.symlinkSync(target, path.join(home, 'config.json'));
  const r = child(home, "try { require('./lib/cloud-key').forgetMarker(); console.log('written'); } catch (e) { console.log('refused: ' + e.message); }");
  assert.equal(fs.readFileSync(target, 'utf8'), content);
  assert.match(r.stdout, /refused: .*config\.json is a link/);
});

test('stats.json: a link at the file or at a guessed temporary name leaves the victim intact', posix, (t) => {
  const { home, victim } = setup(t);
  fs.symlinkSync(victim, path.join(home, 'stats.json'));
  for (let i = 0; i < 3; i++) fs.symlinkSync(victim, path.join(home, 'stats.json.' + process.pid + '.' + (Date.now() + i) + '.tmp'));
  child(home, "require('./lib/stats').record({ layer: 'hook', agent: 'claude-code', decision: 'allow' });");
  intact(victim);
});

test('stats.json: a hard link leaves the victim intact', posix, (t) => {
  const { home, victim } = setup(t);
  fs.linkSync(victim, path.join(home, 'stats.json'));
  child(home, "require('./lib/stats').record({ layer: 'hook', agent: 'claude-code', decision: 'allow' });");
  intact(victim);
});

test('stats.json: a pipe at the file never makes zn wait', posix, (t) => {
  const { home } = setup(t);
  if (!mkfifo(path.join(home, 'stats.json'))) return t.skip('mkfifo not available');
  const r = child(home, "const s = require('./lib/stats'); s.record({ layer: 'hook', agent: 'claude-code', decision: 'allow' }); console.log(JSON.stringify(Object.keys(s.load())));");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.lstatSync(path.join(home, 'stats.json')).isFIFO(), true);
});

test('stats.json: the normal path still records', posix, (t) => {
  const { home } = setup(t);
  child(home, "require('./lib/stats').record({ layer: 'hook', agent: 'claude-code', decision: 'allow' });");
  const data = JSON.parse(fs.readFileSync(path.join(home, 'stats.json'), 'utf8'));
  assert.equal(typeof data.days, 'object');
  assert.deepEqual(fs.readdirSync(home), ['stats.json']);
});

/* ------------------------------ hook state (writeSeen) ------------------------------ */

test('hook state file: a link or a hard link at the name is replaced, never followed', posix, (t) => {
  const { home, victim } = setup(t);
  const code = "const r = require('./lib/hooks/runner'); const f = require('path').join(process.env.ZN_HOME, 'state', 'config-change-abc.json'); r.writeSeen(f, ['k1']); console.log(JSON.stringify(r.readSeen(f)));";
  const state = path.join(home, 'state');
  fs.mkdirSync(state);
  fs.symlinkSync(victim, path.join(state, 'config-change-abc.json'));
  let r = child(home, code);
  intact(victim);
  assert.equal(r.stdout.trim(), '["k1"]');
  fs.unlinkSync(path.join(state, 'config-change-abc.json'));
  fs.linkSync(victim, path.join(state, 'config-change-abc.json'));
  r = child(home, code);
  intact(victim);
  assert.equal(r.stdout.trim(), '["k1"]');
});

test('hook state file: a pipe at the name never blocks the hook', posix, (t) => {
  const { home } = setup(t);
  const state = path.join(home, 'state');
  if (!mkfifo(path.join(state, 'config-change-abc.json'))) return t.skip('mkfifo not available');
  const code = "const r = require('./lib/hooks/runner'); const f = require('path').join(process.env.ZN_HOME, 'state', 'config-change-abc.json'); console.log(JSON.stringify(r.readSeen(f))); r.writeSeen(f, ['k1']); console.log(JSON.stringify(r.readSeen(f)));";
  const r = child(home, code);
  assert.deepEqual(r.stdout.trim().split('\n'), ['[]', '["k1"]']);
});

/* ------------------------------ secrets_request log ------------------------------ */

async function request(home) {
  const { createSecretsServer } = require('../lib/broker/mcp');
  const lines = [];
  const srv = createSecretsServer({
    vault: { async list() { return []; }, async hasSecret() { return false; } },
    engine: {}, home, notify: (l) => lines.push(l),
  });
  const res = await srv.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'secrets_request', arguments: { name: 'STRIPE_API_KEY', reason: 'create a test charge' } } });
  return JSON.parse(res.result.content[0].text);
}

test('secrets_request: a link or a hard link at requests.jsonl is refused, the victim intact, and the answer says so', posix, async (t) => {
  const { base, victim } = setup(t);
  const home = path.join(base, 'h');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  const log = path.join(home, '.zn', 'requests.jsonl');
  fs.symlinkSync(victim, log);
  let data = await request(home);
  intact(victim);
  assert.match(data.message, /could not be written to the request log\./);
  fs.unlinkSync(log);
  fs.linkSync(victim, log);
  data = await request(home);
  intact(victim);
  assert.match(data.message, /could not be written to the request log\./);
});

test('secrets_request: the answer to the agent never names a local path when the request log is refused', posix, async (t) => {
  const { base, victim } = setup(t);
  const home = path.join(base, 'h');
  fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
  const log = path.join(home, '.zn', 'requests.jsonl');
  const plant = [() => fs.symlinkSync(victim, log), () => fs.linkSync(victim, log), () => mkfifo(log)];
  for (const make of plant) {
    try { fs.unlinkSync(log); } catch (_) { /* first round */ }
    if (make() === false) continue;
    const data = await request(home);
    const text = JSON.stringify(data);
    assert.match(data.message, /could not be written to the request log\./);
    for (const p of [home, base, log, require('os').homedir()]) assert.ok(!text.includes(p), 'the answer names ' + p);
    assert.doesNotMatch(text, /requests\.jsonl/);
  }
  intact(victim);
});

test('secrets_request: a pipe at requests.jsonl does not block, and the normal path still logs', posix, async (t) => {
  const { base } = setup(t);
  const home = path.join(base, 'h');
  const log = path.join(home, '.zn', 'requests.jsonl');
  if (!mkfifo(log)) return t.skip('mkfifo not available');
  const data = await request(home);
  assert.match(data.message, /could not be written to the request log\./);
  fs.unlinkSync(log);
  const ok = await request(home);
  assert.doesNotMatch(ok.message, /could not be written/);
  assert.match(fs.readFileSync(log, 'utf8'), /STRIPE_API_KEY/);
  assert.equal(fs.statSync(log).mode & 0o777, 0o600);
});

/* ------------------------- vault audit log and MCP pins ------------------------- */

test('vault audit log: a pipe at the log fails at once and is not written', posix, (t) => {
  const { home } = setup(t);
  const log = path.join(home, 'audit.log');
  if (!mkfifo(log)) return t.skip('mkfifo not available');
  const code = "const a = require('./lib/vault/audit'); const key = Buffer.alloc(32, 1); const f = " + JSON.stringify(log) + "; " +
    "for (const run of [() => a.lastRecord(f), () => a.forEachLine(f, () => {}), () => a.append({ event: 'x' }, { file: f, key })]) { try { run(); console.log('no error'); } catch (e) { console.log(e.message); } }";
  const r = child(home, code);
  assert.deepEqual(r.stdout.trim().split('\n'), Array(3).fill('the audit log is not a regular file'));
});

test('vault audit log: a pipe that appears after the tail read is refused when append opens the log', posix, (t) => {
  const { home } = setup(t);
  const log = path.join(home, 'audit.log');
  fs.mkdirSync(home, { recursive: true });
  // The log does not exist when append reads its tail; a pipe takes its name just before the write open,
  // so that open itself fails (ENXIO: no reader) and must give the same message.
  const code = "const fs = require('fs'); const { spawnSync } = require('child_process'); const f = " + JSON.stringify(log) + "; " +
    "const real = fs.openSync; fs.openSync = function (p, flags, ...rest) { " +
    "if (p === f && typeof flags === 'number' && (flags & fs.constants.O_WRONLY)) { fs.openSync = real; spawnSync('mkfifo', [f]); } " +
    "return real.call(this, p, flags, ...rest); }; " +
    "const a = require('./lib/vault/audit'); " +
    "try { a.append({ event: 'x' }, { file: f, key: Buffer.alloc(32, 1) }); console.log('no error'); } catch (e) { console.log(e.message); } " +
    "console.log(fs.lstatSync(f).isFIFO() ? 'fifo' : 'not fifo');";
  const r = child(home, code);
  assert.deepEqual(r.stdout.trim().split('\n'), ['the audit log is not a regular file', 'fifo']);
});

test('vault audit log: the normal path still appends', posix, (t) => {
  const { home } = setup(t);
  const log = path.join(home, 'vault', 'audit.log');
  const code = "const a = require('./lib/vault/audit'); const key = Buffer.alloc(32, 1); const f = " + JSON.stringify(log) + "; a.append({ event: 'x' }, { file: f, key }); console.log(a.lastRecord(f).seq);";
  const r = child(home, code);
  assert.equal(r.stdout.trim(), '1');
});

test('MCP pins: a pipe at a server file fails at once', posix, (t) => {
  const { home } = setup(t);
  if (!mkfifo(path.join(home, 'mcp-pins', '0123456789abcdef.json'))) return t.skip('mkfifo not available');
  const r = child(home, "try { console.log(JSON.stringify(require('./lib/mcp-pins').list())); } catch (e) { console.log('refused: ' + e.message); }");
  assert.match(r.stdout, /refused: .*not a regular file|unreadable pins file/);
});

/* ------------------------------ evidence log ------------------------------ */

test('evidence log: a pipe at evidence.jsonl never hangs the writer, verify, export or pack', posix, (t) => {
  const { home } = setup(t);
  if (!mkfifo(path.join(home, 'evidence.jsonl'))) return t.skip('mkfifo not available');
  const w = child(home, "const e = require('./lib/evidence'); try { e.logEvidence({ layer: 'hook', decision: 'allow' }, " + JSON.stringify(path.join(home, 'evidence.jsonl')) + "); console.log('logged'); } catch (e2) { console.log(e2.message); }");
  assert.equal(w.status, 0, w.stderr);
  assert.equal(fs.lstatSync(path.join(home, 'evidence.jsonl')).isFIFO(), true);
  for (const args of [['evidence', '--verify'], ['evidence', '--export'], ['evidence', 'pack', '--out', path.join(home, 'out-pack')]]) {
    const r = cli(home, args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stdout + r.stderr, /not a regular file/, args.join(' ') + ': ' + r.stdout + r.stderr);
  }
});

test('evidence log: a link to a regular ledger is still read (a relocated log is allowed)', posix, (t) => {
  const { home, base } = setup(t);
  const real = path.join(base, 'real-evidence.jsonl');
  child(home, "require('./lib/evidence').logEvidence({ layer: 'hook', decision: 'allow' }, " + JSON.stringify(real) + ");");
  assert.ok(fs.statSync(real).size > 0);
  fs.symlinkSync(real, path.join(home, 'evidence.jsonl'));
  const r = cli(home, ['evidence', '--export']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"id":"ev_/);
});
