#!/usr/bin/env node
'use strict';
// Runs every test of the package, in order. A step that fails does not stop the next ones: the failed steps are listed at the end.
//
//   1. the files named in test/runner-plain.json, each with plain `node <file>`
//   2. every other test/*.test.js under `node --test`, in as few commands as fit (see COMMAND_CHARS)
//   3. test/integration/test_agent_workflows.js
//   4. `node bin/cli.js test`
//
// A new test/*.test.js is picked up by step 2 without touching package.json.
// Files that must run with plain `node` are listed in runner-plain.json.
//
//   node test/run-all.js          run everything
//   node test/run-all.js --list   print the steps without running them

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const testDir = __dirname;

// test/*.test.js files that are not tests of their own (none today).
// Add a name here with a comment saying why.
const EXCLUDE = [];

// Test-looking files that have their own explicit step.
const EXPLICIT = ['integration/test_agent_workflows.js'];
// Windows refuses a command line over 32,767 characters, so the list of files is cut into groups well below it.
const COMMAND_CHARS = 24000;
const TEST_NAME = /(\.test\.[cm]?js|_test\.js)$/;

function walk(dir, base) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out = out.concat(walk(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

// Files under dir that look like tests but no step runs (paths relative to dir).
function uncovered(dir, { plain, harness, exclude }) {
  const covered = new Set([...plain, ...harness, ...exclude, ...EXPLICIT]);
  return walk(dir, '').filter((f) => TEST_NAME.test(f) && !covered.has(f)).sort();
}

// The files in the same order, in groups whose names (with a space and quotes each) stay within max characters.
function groups(files, max) {
  const out = [];
  let size = 0;
  for (const f of files) {
    if (!out.length || size + f.length + 3 > max) { out.push([]); size = 0; }
    out[out.length - 1].push(f);
    size += f.length + 3;
  }
  return out;
}

function load() {
  const plain = JSON.parse(fs.readFileSync(path.join(testDir, 'runner-plain.json'), 'utf8'));
  if (!Array.isArray(plain) || plain.some((f) => typeof f !== 'string')) {
    throw new Error('runner-plain.json must be an array of file names');
  }
  const missing = plain.filter((f) => !fs.existsSync(path.join(testDir, f)));
  if (missing.length) throw new Error('runner-plain.json names missing files: ' + missing.join(', '));
  const dup = plain.filter((f, i) => plain.indexOf(f) !== i);
  if (dup.length) throw new Error('runner-plain.json lists a file twice: ' + dup.join(', '));
  const bad = EXCLUDE.filter((f) => !fs.existsSync(path.join(testDir, f)));
  if (bad.length) throw new Error('EXCLUDE names missing files: ' + bad.join(', '));

  const discovered = fs.readdirSync(testDir).filter((f) => f.endsWith('.test.js')).sort();
  const harness = discovered.filter((f) => !plain.includes(f) && !EXCLUDE.includes(f));

  const rel = (f) => 'test/' + f;
  const steps = [];
  for (const f of plain) steps.push({ label: rel(f), args: [rel(f)] });
  if (!harness.length) throw new Error('no test/*.test.js files found for node --test');
  for (const files of groups(harness.map(rel), COMMAND_CHARS)) {
    steps.push({ label: 'node --test (' + files.length + ' of ' + harness.length + ' files)', args: ['--test', ...files], files });
  }
  steps.push({ label: 'test/integration/test_agent_workflows.js', args: ['test/integration/test_agent_workflows.js'] });
  steps.push({ label: 'bin/cli.js test', args: ['bin/cli.js', 'test'] });

  const lost = uncovered(testDir, { plain, harness, exclude: EXCLUDE });
  if (lost.length) throw new Error('test files not run by any step: ' + lost.join(', '));
  return steps;
}

// Runs every step with run(step) -> the result of spawnSync, and returns a line for each one that failed.
function runSteps(steps, run) {
  const failed = [];
  for (const s of steps) {
    const r = run(s);
    if (!r.error && r.status === 0) continue;
    const line = s.label + (r.error ? ' (' + r.error.message + ')' : ' (exit ' + (r.status === null ? 'signal ' + r.signal : r.status) + ')');
    console.error('\nFAILED: ' + line);
    failed.push(line);
    if (r.signal === 'SIGINT') break; // stopped by hand
  }
  return failed;
}

function main() {
  const steps = load();
  if (process.argv.includes('--list')) {
    for (const s of steps) {
      if (s.files) for (const f of s.files) console.log(f);
      else console.log(s.args.join(' '));
    }
    return 0;
  }
  // The vault tests need the bundled age-encryption package. Without `npm ci` about
  // 30 tests in 8 files fail with unrelated-looking errors; say the cause once instead.
  try {
    require.resolve('age-encryption', { paths: [root] });
  } catch (_) {
    console.error('run-all: the age-encryption package is missing, so the vault tests cannot run. Run `npm ci` in ' + root + ' first.');
    return 1;
  }
  const failed = runSteps(steps, (s) => {
    console.log('\n=== ' + s.label + ' ===');
    return spawnSync(process.execPath, s.args, { cwd: root, stdio: 'inherit', shell: false });
  });
  if (failed.length) {
    console.error('\n' + failed.length + ' of ' + steps.length + ' steps FAILED:\n' + failed.map((l) => '  ' + l).join('\n'));
    return 1;
  }
  console.log('\nOK: ' + steps.length + ' steps passed');
  return 0;
}

module.exports = { uncovered, groups, runSteps };

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error('run-all: ' + e.message);
    process.exitCode = 1;
  }
}
