'use strict';

// zn-gate reach --history: scans the local session histories of the agents for secrets and reports a closed
// vocabulary only (agent, file, type, count, action). No value, part of a value or hash is ever printed.
// All values below are obviously fake and are put together at run time.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { history, report } = require('../lib/reach/history');
const { monotonicNow } = require('../lib/monotonic');
const { tempDir } = require('./helpers/tmp');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

// The AWS documentation example key, and fake keys that only have the shape of the real ones.
const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE';
const OPENAI = 'sk-' + 'test-FAKE' + 'A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7';
const GITHUB = 'gh' + 'p_' + 'FAKE0123456789abcdefFAKE0123456789ab';
const ANTHROPIC = 'sk-' + 'ant-api03-' + 'FAKE0123456789abcdefFAKE0123456789abcdef-FAKE';
const FAKES = [AWS, OPENAI, GITHUB, ANTHROPIC];

function jsonl(lines) {
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

function machine(t) {
  const home = tempDir(t, 'zn-hist-home-');
  const env = { HOME: home, USERPROFILE: home, PATH: path.dirname(process.execPath), ZN_STATS: 'off' };
  return { home, env };
}

function put(home, rel, text) {
  const abs = path.join(home, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
}

// Fails when the output holds a fake value, or any run of 8 or more characters of one.
function assertNoSecret(output) {
  for (const v of FAKES) {
    assert.ok(!output.includes(v), 'a whole value is in the output');
    for (let i = 0; i + 8 <= v.length; i++) assert.ok(!output.includes(v.slice(i, i + 8)), 'a fragment of a value is in the output');
  }
}

function claudeFixture(home) {
  put(home, '.claude/projects/-proj-a/sess1.jsonl', jsonl([
    { type: 'user', message: { role: 'user', content: 'deploy with ' + AWS + ' please' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'ok, key ' + AWS + ' and token ' + GITHUB }] } },
    { type: 'user', message: { content: 'nothing here' } },
  ]));
  put(home, '.claude/projects/-proj-a/sess2.jsonl', jsonl([{ type: 'user', message: { content: 'clean session' } }]));
  put(home, '.claude/history.jsonl', jsonl([{ display: 'export OPENAI_API_KEY=' + OPENAI }]));
  put(home, '.codex/sessions/2026/10/30/rollout-2026-10-30T10-00-00-abc.jsonl', jsonl([
    { type: 'response_item', payload: { type: 'message', content: [{ type: 'input_text', text: 'my key is ' + ANTHROPIC }] } },
  ]));
}

test('finds secrets in Claude Code and Codex histories and reports type and count only', (t) => {
  const { home, env } = machine(t);
  claudeFixture(home);
  const r = history({ home, env });
  assert.equal(r.tool, 'zn-gate reach --history');
  assert.equal(r.version, 1);
  const f = (agent, file, type) => r.findings.find((x) => x.agent === agent && x.file === file && x.type === type);
  assert.equal(f('claude-code', '~/.claude/projects/-proj-a/sess1.jsonl', 'AWS_KEY').count, 2);
  assert.equal(f('claude-code', '~/.claude/projects/-proj-a/sess1.jsonl', 'GITHUB_TOKEN').count, 1);
  assert.equal(f('claude-code', '~/.claude/history.jsonl', 'OPENAI_KEY').count, 1);
  assert.equal(f('codex', '~/.codex/sessions/2026/10/30/rollout-2026-10-30T10-00-00-abc.jsonl', 'ANTHROPIC_KEY').count, 1);
  assert.ok(!r.findings.some((x) => x.file.endsWith('sess2.jsonl')));
  assert.match(f('claude-code', '~/.claude/projects/-proj-a/sess1.jsonl', 'AWS_KEY').action, /^Rotate this AWS access key .*delete this session file/);
  assert.equal(r.totals.files_scanned, 4);
  assert.equal(r.totals.files_with_secrets, 3);
  assert.equal(r.totals.secrets, 5);
  assert.equal(r.time_limit_hit, false);
  assert.deepEqual(r.incomplete, []);
  assert.ok(r.notes.some((n) => /already be rotated/.test(n)));
  assert.ok(r.notes.some((n) => /already sent to your model provider/.test(n)));
  const ids = r.agents.map((a) => a.id);
  assert.deepEqual(ids, ['claude-code', 'codex', 'cursor', 'opencode', 'gemini-cli', 'copilot', 'antigravity', 'zcode']);
  assert.equal(r.agents.find((a) => a.id === 'cursor').reason, 'database');
});

test('no output format holds a secret value or a part of one', (t) => {
  const { home, env } = machine(t);
  claudeFixture(home);
  const r = history({ home, env });
  let text = '';
  report(r, (s) => { text += s; });
  assertNoSecret(text);
  assertNoSecret(JSON.stringify(r));
  const cli = spawnSync(process.execPath, [CLI, 'reach', '--history'], { encoding: 'utf8', env });
  assert.equal(cli.status, 0);
  assertNoSecret(cli.stdout + cli.stderr);
  const cliJson = spawnSync(process.execPath, [CLI, 'reach', '--history', '--json'], { encoding: 'utf8', env });
  assert.equal(cliJson.status, 0);
  assertNoSecret(cliJson.stdout + cliJson.stderr);
  assert.match(cli.stdout, /AWS_KEY/);
});

test('--json has a stable schema', (t) => {
  const { home, env } = machine(t);
  claudeFixture(home);
  const cli = spawnSync(process.execPath, [CLI, 'reach', '--history', '--json'], { encoding: 'utf8', env });
  const r = JSON.parse(cli.stdout);
  assert.deepEqual(Object.keys(r).sort(), ['agents', 'elapsed_ms', 'findings', 'incomplete', 'max_seconds', 'notes', 'time_limit_hit', 'tool', 'totals', 'version']);
  assert.deepEqual(Object.keys(r.agents[0]).sort(), ['bytes', 'files', 'id', 'name', 'reason', 'scanned']);
  assert.deepEqual(Object.keys(r.findings[0]).sort(), ['action', 'agent', 'count', 'file', 'type']);
  assert.deepEqual(Object.keys(r.totals).sort(), ['bytes_scanned', 'files_not_reached', 'files_scanned', 'files_with_secrets', 'secrets']);
  for (const f of r.findings) {
    assert.match(f.type, /^[A-Z0-9_]+$/);
    assert.ok(Number.isInteger(f.count) && f.count > 0);
  }
});

test('a clean home folder reports nothing and writes nothing', (t) => {
  const { home, env } = machine(t);
  put(home, '.claude/projects/p/s.jsonl', jsonl([{ type: 'user', message: { content: 'hello' } }]));
  const r = history({ home, env });
  assert.deepEqual(r.findings, []);
  let text = '';
  report(r, (s) => { text += s; });
  assert.match(text, /No secret found/);
  assert.match(text, /cannot see what was already sent to your model provider/);
  // Nothing was written: no evidence log, no memory file.
  assert.deepEqual(fs.readdirSync(home).sort(), ['.claude']);
});

test('a secret already replaced by a zn marker is not counted', (t) => {
  const { home, env } = machine(t);
  put(home, '.claude/projects/p/s.jsonl', jsonl([{ type: 'user', message: { content: 'key __ZN_AWS_KEY_1__ and __ZN_REDACTED_OPENAI_KEY__' } }]));
  assert.deepEqual(history({ home, env }).findings, []);
});

test('a line longer than one read chunk is scanned whole', (t) => {
  const { home, env } = machine(t);
  const pad = 'x '.repeat(750000);
  put(home, '.codex/sessions/s.jsonl', jsonl([{ text: pad + ' ' + AWS + ' ' + pad }, { text: AWS }]));
  const r = history({ home, env });
  assert.equal(r.findings.find((f) => f.type === 'AWS_KEY').count, 2);
});

test('plain text lines that are not JSON are scanned too', (t) => {
  const { home, env } = machine(t);
  put(home, '.claude/history.jsonl', 'not json: ' + AWS + '\n{broken ' + GITHUB + '\n');
  const r = history({ home, env });
  assert.deepEqual(r.findings.map((f) => f.type).sort(), ['AWS_KEY', 'GITHUB_TOKEN']);
});

test('links are never followed out of the home folder', (t) => {
  const { home, env } = machine(t);
  const outside = tempDir(t, 'zn-hist-outside-');
  put(outside, 'x/stolen.jsonl', jsonl([{ text: AWS }]));
  put(outside, 'secret.jsonl', jsonl([{ text: GITHUB }]));
  try {
    fs.mkdirSync(path.join(home, '.claude/projects/p'), { recursive: true });
    fs.symlinkSync(path.join(outside, 'x'), path.join(home, '.claude/projects/linkdir'), 'dir');
    fs.symlinkSync(path.join(outside, 'secret.jsonl'), path.join(home, '.claude/projects/p/linkfile.jsonl'));
    fs.symlinkSync(outside, path.join(home, '.codex'), 'dir');
  } catch (_) {
    t.skip('symbolic links are not allowed here');
    return;
  }
  const r = history({ home, env });
  assert.deepEqual(r.findings, []);
  const reasons = r.incomplete.map((i) => i.file + ' ' + i.reason).sort();
  assert.deepEqual(reasons, ['~/.claude/projects/linkdir symlink', '~/.claude/projects/p/linkfile.jsonl symlink', '~/.codex symlink']);
  assert.equal(r.agents.find((a) => a.id === 'codex').scanned, false);
});

test('a config folder named by the environment inside the home folder is shown relative to home', (t) => {
  const { home, env } = machine(t);
  put(home, 'cfg/projects/p/s.jsonl', jsonl([{ text: AWS }]));
  const r = history({ home, env: { ...env, CLAUDE_CONFIG_DIR: path.join(home, 'cfg') } });
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].file, '~/cfg/projects/p/s.jsonl');
});

test('a config folder named by the environment is honoured wherever it points', (t) => {
  const { home, env } = machine(t);
  const outside = tempDir(t, 'zn-hist-outside-');
  put(outside, 'projects/p/s.jsonl', jsonl([{ text: AWS }]));
  put(outside, 'codexhome/sessions/2026/s.jsonl', jsonl([{ text: GITHUB }]));
  const r = history({ home, env: { ...env, CLAUDE_CONFIG_DIR: outside, CODEX_HOME: path.join(outside, 'codexhome') } });
  assert.equal(r.agents.find((a) => a.id === 'claude-code').scanned, true);
  assert.equal(r.agents.find((a) => a.id === 'codex').scanned, true);
  assert.deepEqual(r.findings.map((f) => f.agent + ' ' + f.type).sort(), ['claude-code AWS_KEY', 'codex GITHUB_TOKEN'].sort());
  assert.ok(r.findings.every((f) => !f.file.includes(home) && !f.file.includes('\n')));
  let text = '';
  report(r, (s) => { text += s; });
  assert.doesNotMatch(text, /no history found/);
});

test('a file below the depth limit is reported, naming the limit', (t) => {
  const { home, env } = machine(t);
  put(home, '.claude/projects/a/b/c/d/e/f/g/h/deep.jsonl', jsonl([{ text: AWS }]));
  put(home, '.claude/projects/p/ok.jsonl', jsonl([{ text: 'clean' }]));
  const r = history({ home, env });
  const d = r.incomplete.filter((i) => i.reason === 'too-deep');
  assert.equal(d.length, 1);
  assert.equal(d[0].agent, 'claude-code');
  assert.equal(d[0].limit, 6);
  let text = '';
  report(r, (s) => { text += s; });
  assert.match(text, /NOT FULLY SCANNED/);
  assert.match(text, /too deep.*6 levels/);
  assert.doesNotMatch(text, /No secret found/);
});

test('the supported agents whose history is not read are listed as not scanned yet', (t) => {
  const { home, env } = machine(t);
  const r = history({ home, env });
  assert.deepEqual(r.agents.map((a) => a.id), ['claude-code', 'codex', 'cursor', 'opencode', 'gemini-cli', 'copilot', 'antigravity', 'zcode']);
  for (const id of ['gemini-cli', 'copilot', 'antigravity', 'zcode']) {
    const a = r.agents.find((x) => x.id === id);
    assert.equal(a.scanned, false);
    assert.equal(a.reason, 'not-yet');
  }
  let text = '';
  report(r, (s) => { text += s; });
  for (const n of ['Gemini CLI', 'Copilot', 'Antigravity', 'ZCode']) assert.match(text, new RegExp(n + ' +not scanned yet'));
});

// The time budget and elapsed_ms use a clock that only moves forward, so a wall clock that is set forward or back
// during the run changes neither.
test('a wall clock set forward does not end the time budget', (t) => {
  const { home, env } = machine(t);
  claudeFixture(home);
  let wall = 1800000000000;
  t.mock.method(Date, 'now', () => (wall += 1e10));
  const r = history({ home, env });
  assert.equal(r.time_limit_hit, false);
  assert.equal(r.totals.files_not_reached, 0);
});

test('a wall clock set back neither makes elapsed_ms negative nor stops the time limit', (t) => {
  const { home, env } = machine(t);
  claudeFixture(home);
  let wall = 1800000000000;
  t.mock.method(Date, 'now', () => (wall -= 1e10));
  const ok = history({ home, env });
  assert.ok(ok.elapsed_ms >= 0 && ok.elapsed_ms < 60000);
  const cut = history({ home, env, _maxMs: -1 });
  assert.equal(cut.time_limit_hit, true);
  assert.equal(cut.totals.files_scanned, 0);
});

test('when the time limit is reached the files not fully scanned are listed', (t) => {
  const { home, env } = machine(t);
  claudeFixture(home);
  const r = history({ home, env, _maxMs: -1 });
  assert.equal(r.time_limit_hit, true);
  assert.equal(r.totals.files_scanned, 0);
  assert.equal(r.totals.files_not_reached, 4);
  assert.equal(r.incomplete.length, 4);
  assert.ok(r.incomplete.every((i) => i.reason === 'time-limit'));
  let text = '';
  report(r, (s) => { text += s; });
  assert.match(text, /NOT FULLY SCANNED/);
  assert.match(text, /time limit was reached/);
  assert.doesNotMatch(text, /No secret found/);
});

test('usage errors', (t) => {
  const { env } = machine(t);
  const run = (...a) => spawnSync(process.execPath, [CLI, 'reach', ...a], { encoding: 'utf8', env });
  for (const bad of [['--history', '.'], ['--history', '--sarif'], ['--history', '--remember'], ['--history', '--fail-on', 'high'],
    ['--history', '--max-seconds', '0'], ['--history', '--max-seconds', 'x'], ['--max-seconds', '5']]) {
    const r = run(...bad);
    assert.equal(r.status, 2, bad.join(' '));
    assert.match(r.stderr, /usage: zn-gate reach/);
  }
  assert.equal(run('--history', '--max-seconds', '5').status, 0);
});

// A 300 MB history made at run time and never kept. Opt in with ZN_HISTORY_BIG=1: it takes a while.
test('a 300 MB history is scanned in streaming mode', { skip: process.env.ZN_HISTORY_BIG !== '1' }, (t) => {
  const { home, env } = machine(t);
  const file = path.join(home, '.claude/projects/big/huge.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  const body = 'lorem ipsum dolor sit amet consectetur '.repeat(100);
  const plain = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: body }] } }) + '\n';
  const withKey = JSON.stringify({ type: 'user', message: { content: body + AWS } }) + '\n';
  let written = 0;
  let keys = 0;
  for (let i = 0; written < 300 * 1024 * 1024; i++) {
    const line = i % 5000 === 0 ? (keys++, withKey) : plain;
    fs.writeSync(fd, line);
    written += line.length;
  }
  fs.closeSync(fd);
  const before = process.memoryUsage().rss;
  const r = history({ home, env, maxSeconds: 900 });
  const rssGrowthMb = (process.memoryUsage().rss - before) / 1048576;
  process.stderr.write('big history: ' + (written / 1048576).toFixed(0) + ' MB in ' + r.elapsed_ms + ' ms, rss growth ' + rssGrowthMb.toFixed(0) + ' MB\n');
  assert.equal(r.findings.find((f) => f.type === 'AWS_KEY').count, keys);
  assert.equal(r.incomplete.length, 0);
  assert.ok(r.totals.bytes_scanned >= 300 * 1024 * 1024);
  assert.ok(rssGrowthMb < 400);
});

// Deadline handling with a fake clock and a stub engine that counts one finding per call.
function fakeNow(okCalls) {
  let n = 0;
  return () => (++n <= okCalls ? 0 : 1e15);
}

function stubEngine() {
  const e = { calls: 0, scan() { e.calls++; return [{ type: 'AWS_KEY', source: 'rule' }]; } };
  return e;
}

function scanWith(t, text, now, engine) {
  const { _internal } = require('../lib/reach/history');
  const { home } = machine(t);
  const abs = put(home, 'f.jsonl', text);
  return _internal.scanFile(engine, abs, 1, now);
}

test('a file read to the end is complete even if the deadline passes before the empty read', (t) => {
  const engine = stubEngine();
  const r = scanWith(t, 'first line here\nlast line here', fakeNow(1), engine);
  assert.equal(r.complete, true);
  assert.equal(r.reason, null);
  assert.equal(engine.calls, 2); // the last line, which has no newline, is flushed too
});

test('a deadline in the middle of a file reports time-limit with partial results', (t) => {
  const engine = stubEngine();
  const line = 'x'.repeat(99) + '\n';
  const r = scanWith(t, line.repeat(30000), fakeNow(1), engine); // about 3 MB: three chunks
  assert.equal(r.complete, false);
  assert.equal(r.reason, 'time-limit');
  assert.ok(engine.calls > 0 && engine.calls < 30000);
});

test('one very long line stops at the first slice boundary past the deadline', () => {
  // scanLine is called directly, so no chunk check can stop the read first: only the deadline check between slices
  // is under test. The line is cut into several slices of SLICE_CHARS.
  const { _internal: I } = require('../lib/reach/history');
  const text = 'filler words '.repeat(1000000); // about 13 MB
  const slices = I.cuts(text).length - 1;
  assert.ok(slices >= 3, 'slices = ' + slices);
  // Never past the deadline: every slice is scanned (slice 1 once, every later slice and its overlap twice).
  const all = stubEngine();
  I.scanLine(all, text, {}, () => false);
  assert.equal(all.calls, 1 + 2 * (slices - 1));
  // The first boundary check says "in time", the second says "past it": slices 1 and 2 are scanned, then it stops.
  const engine = stubEngine();
  let checks = 0;
  const counts = {};
  assert.throws(() => I.scanLine(engine, text, counts, () => ++checks > 1), (e) => e && e.constructor && e.constructor.name === 'TimeUp');
  assert.equal(checks, 2);
  assert.equal(engine.calls, 3); // slice 1, then slice 2 and the overlap it shares with slice 1
  assert.ok((counts.AWS_KEY || 0) > 0, 'what was scanned before the deadline is still counted');
});

// Long lines with the real engine. The filler has no space or line break, so the first cut falls exactly at
// SLICE_CHARS, and its characters are outside the token alphabet, so they do not stick to a key.
function longLineCase(t, pieces) {
  const { _internal } = require('../lib/reach/history');
  const engine = require('../lib/scrub/engine');
  const { home } = machine(t);
  const abs = put(home, 'long.jsonl', pieces.join('') + '\n');
  return { r: _internal.scanFile(engine, abs, monotonicNow() + 600000) };
}

test('a secret across a slice cut of a long line is found exactly once', (t) => {
  const { _internal: I } = require('../lib/reach/history');
  const S = I.SLICE_CHARS;
  const before = ';'.repeat(S - 17);
  const text = before + GITHUB + ';'.repeat(200000);
  assert.deepEqual(I.cuts(text).slice(0, 2), [0, S]); // the cut is inside the key
  assert.ok(before.length < S && before.length + GITHUB.length > S);
  const scrub = require('../lib/scrub/engine');
  const plain = (s) => scrub.scan(s, { exact: false, pii: false }).filter((x) => x.type === 'GITHUB_TOKEN').length;
  assert.equal(plain(text.slice(0, S)) + plain(text.slice(S)), 0); // without the overlap, neither slice sees it
  const { r } = longLineCase(t, [text]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.counts, { GITHUB_TOKEN: 1 });
});

test('a secret inside one slice, or inside the overlap of two, is found exactly once', (t) => {
  const { _internal: I } = require('../lib/reach/history');
  const S = I.SLICE_CHARS;
  const O = I.overlapChars();
  const f = (n) => ';'.repeat(n);
  // AWS well inside slice 1; AWS inside the text slice 1 and slice 2 both read; a GitHub key across the far end of
  // that shared text; AWS well inside slice 2.
  const parts = [f(1000), AWS, f(S - 1000 - AWS.length + 5000), AWS];
  const sofar = parts.join('').length;
  parts.push(f(S + O - 17 - sofar), GITHUB, f(100000), AWS, f(10000));
  const text = parts.join('');
  assert.equal(I.cuts(text)[1], S);
  assert.ok(text.indexOf(GITHUB) < S + O && text.indexOf(GITHUB) + GITHUB.length > S + O);
  const { r } = longLineCase(t, [text]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.counts, { AWS_KEY: 3, GITHUB_TOKEN: 1 });
});

test('the overlap comes from the secret rules and holds the longest of them twice', () => {
  const { _internal: I } = require('../lib/reach/history');
  const { PATTERNS } = require('../lib/scrub/patterns');
  const longest = I.longestSecretMatch(PATTERNS.filter((p) => p.re instanceof RegExp).map((p) => p.re.source));
  assert.ok(longest >= 16384); // the private key block rule reads up to 16384 characters of body
  assert.equal(I.overlapChars(), Math.max(64 * 1024, 2 * longest));
  assert.equal(I.overlapChars(), 64 * 1024); // the same overlap as the Python package
  assert.equal(I.longestSecretMatch(['a{2,40}b{3}c{5,}']), 16 + 40 + 3 + 5);
});

// Same corpus and same expected files as the Python test "test_a_home_over_the_file_cap_keeps_the_same_files_as_npm".
// Names are compared by UTF-8 bytes, so U+1F600 (after U+FF01 in code points, before it in UTF-16) is the file left out.
test('a home over the file cap keeps the same files as the Python package', (t) => {
  const { home, env } = machine(t);
  const names = ['B.jsonl', 'a.jsonl', 'z.jsonl', '\u00e9.jsonl', '\uff01.jsonl', '\u{1f600}.jsonl'];
  for (const n of names) put(home, '.claude/projects/p/' + n, jsonl([{ text: 'key ' + AWS }]));
  const r = history({ home, env, _maxFiles: 5 });
  const files = [...new Set(r.findings.map((f) => f.file.split('/').pop()))].sort();
  assert.deepEqual(files, ['B.jsonl', 'a.jsonl', 'z.jsonl', '\u00e9.jsonl', '\uff01.jsonl']);
  assert.ok(r.incomplete.some((i) => i.reason === 'too-many-files' && i.limit === 5));
});
