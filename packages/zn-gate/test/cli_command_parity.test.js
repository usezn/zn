'use strict';
// Command and subcommand parity between the Node CLI and the Python CLI.
//
// The commands come from `zn-gate --help`. Every command must exist in the Python
// package or be listed as npm-only in test/fixtures/cli-parity.json, and every
// subcommand of a command that the Python package has must exist in Python or be
// listed as npm-only. The Python test (packages/zn-gate-py/tests/test_cli_command_parity.py)
// checks the other direction and checks that the fixture matches the real Python parser.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cli-parity.json'), 'utf8'));

// Known gaps: what the Python package is missing today. The test fails when a new gap
// appears and when a listed gap is closed, so remove the entry once it is fixed.
const KNOWN_GAP_COMMANDS = [];
const KNOWN_GAP_SUBCOMMANDS = [
  // `evidence pack --out DIR` is in the Node help and in docs/cli.md ("Evidence pack for
  // auditors"); docs/cli.md does not call it npm-only, and the Python `evidence` command
  // has no pack. Tracked on the board.
  'evidence pack',
];

const SECTION = /^[A-Z][^\n]*:$/;

// The leading lowercase words of an entry: "secret set NAME" -> [secret, set];
// "scan <path>" -> [scan]; "--json" or "-V" -> [].
function leadingWords(entry) {
  const words = [];
  for (const w of entry.trim().split(' ')) {
    if (!/^[a-z][a-z0-9-]*$/.test(w)) break;
    words.push(w);
  }
  return words;
}

// Reads the help text. Entries are the lines of the COMMANDS, SECRETS, VAULT and TEAM
// sections that start with two spaces and a name. Subcommands are also taken from
// "cmd sub" written in quotes or parentheses in the help (e.g. "stats share", "(evidence pack --out DIR)").
function parseHelp(text) {
  let section = null;
  const entries = [];
  for (const line of text.split('\n')) {
    if (SECTION.test(line)) {
      section = line;
      continue;
    }
    if (section === null || /OPTIONS|EXAMPLES|USAGE/.test(section)) continue;
    if (!/^  \S/.test(line)) continue;
    const column = line.slice(2).split(/\s{2,}/)[0];
    for (const part of column.split(', ')) entries.push(leadingWords(part));
  }
  const commands = new Set();
  const subcommands = new Set();
  for (const words of entries) {
    if (words.length > 0) commands.add(words[0]);
  }
  for (const m of text.matchAll(/\(also: ([a-z][a-z-]*)\)/g)) commands.add(m[1]);
  for (const words of entries) {
    if (words.length > 1) subcommands.add(`${words[0]} ${words[1]}`);
  }
  for (const m of text.matchAll(/[("]([a-z][a-z-]*) ([a-z][a-z-]*)[ )"]/g)) {
    if (commands.has(m[1])) subcommands.add(`${m[1]} ${m[2]}`);
  }
  return { commands, subcommands };
}

function nodeHelp() {
  const r = spawnSync(process.execPath, [CLI, '--help'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const node = parseHelp(nodeHelp());
const pythonCommands = new Set(FIXTURE.python_commands);
const npmOnlyCommands = new Set(FIXTURE.npm_only_commands);
const npmOnlySubcommands = new Set(FIXTURE.npm_only_subcommands);
const pythonSubcommands = new Set(FIXTURE.python_subcommands);

test('the help parser finds the commands and subcommands', () => {
  assert.ok(node.commands.size >= 25, [...node.commands].join(' '));
  assert.ok(node.commands.has('secret') && node.commands.has('doctor'));
  assert.ok(node.subcommands.has('secret set') && node.subcommands.has('evidence pack'));
});

test('every Node command is in the Python package or in the npm-only list', () => {
  const gaps = [...node.commands].filter((c) => !pythonCommands.has(c) && !npmOnlyCommands.has(c));
  assert.deepEqual(gaps.sort(), [...KNOWN_GAP_COMMANDS].sort());
});

test('every Python command exists in the Node CLI help', () => {
  const missing = FIXTURE.python_commands.filter((c) => !node.commands.has(c));
  assert.deepEqual(missing, []);
});

test('every Node subcommand of a Python command is in the Python package or in the npm-only list', () => {
  const gaps = [...node.subcommands].filter((s) => {
    const top = s.split(' ')[0];
    return pythonCommands.has(top) && !pythonSubcommands.has(s) && !npmOnlySubcommands.has(s);
  });
  assert.deepEqual(gaps.sort(), [...KNOWN_GAP_SUBCOMMANDS].sort());
});
