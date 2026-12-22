'use strict';

// The hook asks git about every file it is going to write: a git that never answers must not hold the hook.
// And every program zn-gate starts and waits for has a time limit, or is listed here with the reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gitStatusOf } = require('../lib/broker/files');

const ROOT = path.join(__dirname, '..');

test('a git that does not answer is stopped and the file is unknown', { skip: process.platform === 'win32' && 'the stand-in for git is a shell script' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-git-slow-')));
  const before = process.env.PATH;
  try {
    fs.writeFileSync(path.join(dir, 'git'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    process.env.PATH = dir + path.delimiter + before;
    const start = Date.now();
    assert.equal(gitStatusOf(path.join(dir, 'a.txt')), 'unknown');
    const ms = Date.now() - start;
    assert.ok(ms >= 2500 && ms < 20000, 'took ' + ms + ' ms');
  } finally {
    process.env.PATH = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// file -> the calls whose options are built elsewhere, and where their limit is.
const ELSEWHERE = {
  'lib/agents/antigravity.js': ['spawnSync(first, parts.slice(1), spawnOpts)', 'spawnSync(command, { shell: true, ...spawnOpts })'], // spawnOpts, 20 s
  'lib/check.js': ['spawnSync(file, args, { input: JSON.stringify(input), encoding: \'utf8\', timeout, cwd,'], // the parameter, HOOK_TIMEOUT_MS
  'lib/connect-cli.js': ['spawnSync(cmd, args, opts)'], // opts, 15 s
  // spawnProgram: the caller's options. An install step the user watches in the terminal may have no limit.
  'lib/init-guide.js': ['spawnSync(direct[0], [direct[1], ...args], { ...extra,', 'spawnSync(\'"\' + file + \'"\', args, { ...extra,', 'spawnSync(file, args, { ...extra,'],
};

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p);
    return /\.[cm]?js$/.test(e.name) ? [p] : [];
  });
}

/** The text of every spawnSync, execFileSync and execSync call, spaces joined; comments are left out. */
function calls(text) {
  const out = [];
  const re = /(?<!function )\b(?:spawnSync|execFileSync|execSync)\(/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
    if (/^\s*(?:\*|\/\*)|\/\//.test(line)) continue;
    let end = re.lastIndex;
    for (let depth = 1; depth > 0 && end < text.length; end++) {
      if ('([{'.includes(text[end])) depth++;
      else if (')]}'.includes(text[end])) depth--;
    }
    out.push(text.slice(m.index, end).replace(/\s+/g, ' '));
  }
  return out;
}

test('every program that is waited for has a time limit', () => {
  const seen = [];
  const missing = [];
  for (const f of [...sources(path.join(ROOT, 'lib')), ...sources(path.join(ROOT, 'bin'))]) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    for (const call of calls(fs.readFileSync(f, 'utf8'))) {
      const known = (ELSEWHERE[rel] || []).find((k) => call.startsWith(k));
      if (known) seen.push(rel + ' ' + known);
      else if (!/\btimeout\s*:/.test(call)) missing.push(rel + ': ' + call.slice(0, 160));
    }
  }
  assert.deepEqual(missing, [], 'give these calls a timeout');
  const listed = Object.entries(ELSEWHERE).flatMap(([f, l]) => l.map((k) => f + ' ' + k));
  assert.deepEqual(listed.filter((k) => !seen.includes(k)), [], 'these entries match no call any more: remove them');
});
