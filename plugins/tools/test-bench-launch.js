#!/usr/bin/env node
'use strict';

/**
 * Tests for plugins/tools/bench-launch.js. Nothing is launched: bench-launch.js
 * runs in a child process that first loads a stub (a --require file) which
 * replaces child_process.spawnSync and process.hrtime.bigint. The stub packs a
 * tiny fake tarball for `npm pack`, answers the three timed commands with fixed
 * output and durations, and refuses any other command. So the numbers are
 * deterministic, and no hook, plugin, network or model call runs.
 *
 *   node plugins/tools/test-bench-launch.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BENCH = path.resolve(__dirname, 'bench-launch.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-bench-test-')));

/** Runs in the child process before bench-launch.js loads. Replaces only spawnSync and the clock. */
function stubMain() {
  const fs = require('fs');
  const path = require('path');
  const zlib = require('zlib');
  const cp = require('child_process');
  const log = process.env.STUB_LOG;
  const mode = process.env.STUB_MODE || 'same';
  // Milliseconds per kind; each call adds its call number, so the durations of one kind are base + 0, base + 1, ...
  const base = { base: 2, direct: 8, plugin: 12 };
  const count = { base: 0, direct: 0, plugin: 0 };
  let clock = 0n;
  process.hrtime.bigint = () => clock;
  const record = (rec) => fs.appendFileSync(log, JSON.stringify(rec) + '\n');

  function tgzOf(entries) {
    const blocks = [];
    const header = (name, size, type) => {
      const h = Buffer.alloc(512);
      h.write(name, 0, 100, 'utf8');
      h.write('0000644\0', 100);
      h.write('0000000\0', 108);
      h.write('0000000\0', 116);
      h.write(size.toString(8).padStart(11, '0') + '\0', 124);
      h.write('00000000000\0', 136);
      h.write('        ', 148);
      h.write(type, 156);
      h.write('ustar\0', 257);
      h.write('00', 263);
      let sum = 0;
      for (const b of h) sum += b;
      h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
      return h;
    };
    const pad = (body) => Buffer.alloc((512 - (body.length % 512)) % 512);
    for (const [name, text] of Object.entries(entries)) {
      const body = Buffer.from(text);
      const full = 'package/' + name;
      if (full.length > 100) {
        // GNU long name record, as tar writes it for names over 100 bytes.
        const lb = Buffer.from(full + '\0');
        blocks.push(header('././@LongLink', lb.length, 'L'), lb, pad(lb));
      }
      blocks.push(header(full.slice(0, 100), body.length, '0'), body, pad(body));
    }
    blocks.push(Buffer.alloc(1024));
    return zlib.gzipSync(Buffer.concat(blocks));
  }

  function listFiles(dir, rel) {
    const out = [];
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) out.push(...listFiles(dir, r));
      else out.push(r);
    }
    return out;
  }

  cp.spawnSync = (cmd, args, opts) => {
    if (cmd === 'npm') {
      record({ kind: 'npm', cwd: opts.cwd, args });
      if (mode === 'packfail') return { pid: 0, output: [], stdout: '', stderr: 'stub pack failure', status: 1, signal: null };
      const dest = args[args.indexOf('--pack-destination') + 1];
      fs.writeFileSync(path.join(dest, 'zn-gate-9.9.9.tgz'), tgzOf({
        'package.json': JSON.stringify({ name: 'zn-gate', version: '9.9.9' }),
        'lib/hooks/runner.js': 'module.exports = {};\n',
        'lib/big.bin': 'x'.repeat(1048576),
        ['lib/hooks/' + 'a'.repeat(110) + '.js']: 'module.exports = 1;\n',
      }));
      return { pid: 0, output: [], stdout: JSON.stringify([{ filename: 'zn-gate-9.9.9.tgz' }]), stderr: '', status: 0, signal: null };
    }
    if (cmd !== process.execPath) throw new Error('stub refused to run ' + cmd);
    const first = String(args[0]);
    let kind;
    if (first === '-e') kind = 'base';
    else if (first.endsWith('runner.js')) kind = 'direct';
    else if (first.endsWith('zn-launch.js')) kind = 'plugin';
    else throw new Error('stub refused to run ' + args.join(' '));
    const n = count[kind]++;
    // The first call of each kind is slow (cold cache): bench-launch must leave it out of the numbers.
    clock += BigInt((base[kind] + n + (n === 0 ? 50 : 0)) * 1000000);
    let status = 0;
    let stdout = kind === 'base' ? '' : '{"ok":1}\n';
    if (kind === 'plugin' && mode === 'differ-status') status = 3;
    if (kind === 'plugin' && mode === 'differ-out') stdout = '{"ok":2}\n';
    const rec = { kind, args, input: (opts && opts.input) || '' };
    if (kind === 'direct') {
      rec.text = fs.readFileSync(first, 'utf8');
      rec.files = listFiles(path.dirname(path.dirname(path.dirname(first))), '');
    }
    if (kind === 'plugin') {
      const m = /function homeDir\(\) \{ return ("[^"]*")/.exec(fs.readFileSync(first, 'utf8'));
      rec.pinned = m ? JSON.parse(m[1]) : null;
    }
    record(rec);
    return { pid: 0, output: [], stdout, stderr: '', status, signal: null };
  };
}

const stubFile = path.join(tmp, 'stub.js');
fs.writeFileSync(stubFile, '(' + stubMain.toString() + ')();\n');

let runNo = 0;
/** Runs bench-launch.js with the stub; returns the exit status, the output and the calls the stub saw. */
function run(args, { mode = 'same', cwd = tmp } = {}) {
  runNo++;
  const logFile = path.join(tmp, 'calls-' + runNo + '.jsonl');
  const runTmp = path.join(tmp, 'tmp-' + runNo);
  fs.mkdirSync(runTmp);
  const r = spawnSync(process.execPath, ['--require', stubFile, BENCH, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, STUB_MODE: mode, STUB_LOG: logFile, TMPDIR: runTmp, TMP: runTmp, TEMP: runTmp },
  });
  const calls = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const leftover = fs.readdirSync(runTmp).filter((f) => f.startsWith('zn-bench-'));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, leftover };
}

const kinds = (calls) => calls.reduce((o, c) => ((o[c.kind] = (o[c.kind] || 0) + 1), o), {});

let n = 0;
function test(name, fn) {
  fn();
  n++;
  process.stdout.write('ok ' + n + ' - ' + name + '\n');
}

const src = path.join(tmp, 'packages', 'zn-gate');
fs.mkdirSync(src, { recursive: true });

test('packs the package given as the first argument and times each command runs + 1 times', () => {
  const r = run([src, '3']);
  assert.strictEqual(r.status, 0, r.stderr);
  const npm = r.calls.filter((c) => c.kind === 'npm');
  assert.strictEqual(npm.length, 1);
  assert.strictEqual(npm[0].cwd, src);
  assert.deepStrictEqual(kinds(r.calls), { npm: 1, base: 4, direct: 4, plugin: 4 });
});

test('with no arguments it packs packages/zn-gate under the working folder and runs 15 times', () => {
  const work = path.join(tmp, 'work');
  fs.mkdirSync(path.join(work, 'packages', 'zn-gate'), { recursive: true });
  const r = run([], { cwd: work });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.calls.find((c) => c.kind === 'npm').cwd, path.join(work, 'packages', 'zn-gate'));
  assert.deepStrictEqual(kinds(r.calls), { npm: 1, base: 16, direct: 16, plugin: 16 });
});

test('reports the package version and file count, and pins the launcher to a temporary home', () => {
  const r = run([src, '2']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('zn-gate 9.9.9: 4 files, 1.0 MiB;'), r.stdout);
  assert.ok(r.stdout.includes('2 runs each'), r.stdout);
  const plugin = r.calls.find((c) => c.kind === 'plugin');
  assert.ok(plugin.pinned, 'the copied launcher names its home');
  assert.notStrictEqual(plugin.pinned, os.homedir());
  assert.ok(path.basename(plugin.pinned) === 'home', plugin.pinned);
});

test('the three commands get the same PreToolUse event, and the expected arguments', () => {
  const r = run([src, '1']);
  assert.strictEqual(r.status, 0, r.stderr);
  const direct = r.calls.find((c) => c.kind === 'direct');
  const plugin = r.calls.find((c) => c.kind === 'plugin');
  const base = r.calls.find((c) => c.kind === 'base');
  assert.deepStrictEqual(base.args, ['-e', '0']);
  assert.ok(direct.args[0].endsWith(path.join('lib', 'hooks', 'runner.js')), direct.args[0]);
  assert.strictEqual(direct.text, 'module.exports = {};\n', 'the runner that is timed is the packed file, byte for byte');
  assert.ok(direct.files.includes('lib/big.bin') && direct.files.includes('lib/hooks/' + 'a'.repeat(110) + '.js'), 'every packed file is unpacked, long names too: ' + direct.files);
  assert.deepStrictEqual(direct.args.slice(1), ['claude-code']);
  assert.deepStrictEqual(plugin.args.slice(1), ['hook', 'claude-code']);
  assert.strictEqual(direct.input, plugin.input);
  const event = JSON.parse(direct.input);
  assert.strictEqual(event.hook_event_name, 'PreToolUse');
  assert.strictEqual(event.tool_name, 'Bash');
});

test('median and p90 drop the first run and use numeric order; overhead is plugin minus runner', () => {
  // Stub durations (ms): base 2, direct 8, plugin 12, plus the call number, and 50 extra on the first call of
  // each kind. With 4 runs the kept values are base 3..6, direct 9..12, plugin 13..16. Text order would put 10
  // before 9; keeping the first call would move p90 to 52; a median at 0.4 would take 4 instead of 5.
  const r = run([src, '4']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /node -e 0\s+median\s+5\.0 ms\s+p90\s+6\.0 ms/, r.stdout);
  assert.match(r.stdout, /runner\.js claude-code \(no plugin\)\s+median\s+11\.0 ms\s+p90\s+12\.0 ms/, r.stdout);
  assert.match(r.stdout, /zn-launch\.js hook claude-code \(plugin\)\s+median\s+15\.0 ms\s+p90\s+16\.0 ms/, r.stdout);
  assert.ok(r.stdout.includes('launcher overhead (median): 4.0 ms; Node start-up: 5.0 ms'), r.stdout);
});

test('fails with a message on stderr when the launcher exits differently from the runner', () => {
  const r = run([src, '1'], { mode: 'differ-status' });
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes('bench-launch: the launcher answered differently from the runner'), r.stderr);
  assert.ok(!r.stdout.includes('bench-launch:'), 'errors go to stderr only');
});

test('fails when the launcher prints something other than the runner', () => {
  const r = run([src, '1'], { mode: 'differ-out' });
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes('answered differently from the runner'), r.stderr);
});

test('stops after a failed npm pack, runs nothing else and names the failure', () => {
  const r = run([src, '1'], { mode: 'packfail' });
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes('bench-launch: npm pack failed'), r.stderr);
  assert.deepStrictEqual(kinds(r.calls), { npm: 1 });
});

test('removes its temporary folder after a success and after each failure', () => {
  for (const mode of ['same', 'differ-status', 'packfail']) {
    const r = run([src, '1'], { mode });
    assert.deepStrictEqual(r.leftover, [], mode + ' leaves ' + JSON.stringify(r.leftover));
  }
});

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write('1..' + n + '\n');
