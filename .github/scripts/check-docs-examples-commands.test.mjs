// Tests of check-docs-examples-commands.mjs. Run: node --test .github/scripts/check-docs-examples-commands.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkExamples, commandsInLine, documentedCommands, fencedBlocks } from './check-docs-examples-commands.mjs';
import { stripHashComment } from './strip-hash-comment.mjs';

const CLI = '# Ref\n\n## Group\n\n### `init`\n\ntext\n\n### `secret`\n\n#### `secret set`\n\n```sh\n### `fake`\n```\n\n### Plain heading\n';

test('documented commands are the first words of code headings outside fences', () => {
  assert.deepEqual([...documentedCommands(CLI)].sort(), ['init', 'secret']);
});

test('fenced blocks carry the language and line numbers', () => {
  const b = fencedBlocks('a\n```sh\nzn init\n```\n~~~text\nx\n~~~\n');
  assert.equal(b.length, 2);
  assert.equal(b[0].lang, 'sh');
  assert.deepEqual(b[0].lines, [{ n: 3, text: 'zn init' }]);
});

test('commands in a line: programs, npx, prompts, chains, comments', () => {
  assert.deepEqual(commandsInLine('$ zn-gate init --yes'), [{ program: 'zn-gate', sub: 'init' }]);
  assert.deepEqual(commandsInLine('npx -y zn-gate@latest check'), [{ program: 'zn-gate', sub: 'check' }]);
  assert.deepEqual(commandsInLine('zn --json status | jq . && zn-gate why 1'), [
    { program: 'zn', sub: 'status' },
    { program: 'zn-gate', sub: 'why' },
  ]);
  assert.deepEqual(commandsInLine('FOO=1 zn run -- ls # zn nope'), [{ program: 'zn', sub: 'run' }]);
  assert.deepEqual(commandsInLine('zn-gate'), [{ program: 'zn-gate', sub: null }]);
});

test('install lines and other programs are not commands', () => {
  assert.deepEqual(commandsInLine('npm install -g zn-gate'), []);
  assert.deepEqual(commandsInLine('pip install zn-gate'), []);
  assert.deepEqual(commandsInLine('cat ~/.zn/config'), []);
});

test('an undocumented subcommand in a shell block is reported with its line', () => {
  const md = '# Ex\n\n```sh\nzn init\nnpx -y zn-gate bogus --x\n```\n';
  const r = checkExamples(CLI, [{ name: 'docs/examples/a.md', text: md }]);
  assert.equal(r.commands, 2);
  assert.deepEqual(r.problems, [{ file: 'docs/examples/a.md', line: 5, command: 'zn-gate bogus' }]);
});

test('documented commands, other languages and continuation lines pass', () => {
  const md = '```sh\nzn secret set A \\\n  bogus\n```\n```json\nzn bogus\n```\n```text\nzn bogus\n```\n';
  const r = checkExamples(CLI, [{ name: 'a.md', text: md }]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.commands, 1);
});

test('a value-taking option before the subcommand is skipped with its value', () => {
  assert.deepEqual(commandsInLine('zn --stage prod status'), [{ program: 'zn', sub: 'status' }]);
  assert.deepEqual(commandsInLine('zn --long-input off analyze "x"'), [{ program: 'zn', sub: 'analyze' }]);
  assert.deepEqual(commandsInLine('zn --json status'), [{ program: 'zn', sub: 'status' }]);
});

test('a quoted hash does not hide the rest of the command line', () => {
  assert.deepEqual(commandsInLine('zn secret set "a #" && zn bogus'), [
    { program: 'zn', sub: 'secret' },
    { program: 'zn', sub: 'bogus' },
  ]);
  assert.deepEqual(commandsInLine("echo '#' ; zn-gate bogus # zn nope"), [{ program: 'zn-gate', sub: 'bogus' }]);
});

test('an undocumented command after a quoted hash is reported', () => {
  const md = '```sh\nzn secret set "#token" && zn bogus\n```\n';
  const r = checkExamples(CLI, [{ name: 'docs/examples/q.md', text: md }]);
  assert.deepEqual(r.problems, [{ file: 'docs/examples/q.md', line: 2, command: 'zn bogus' }]);
});

test('an escaped hash and a hash inside a word are not comments', () => {
  assert.deepEqual(commandsInLine('zn status \\# zn bogus'), [{ program: 'zn', sub: 'status' }]);
  assert.deepEqual(commandsInLine('zn status a#b && zn bogus'), [
    { program: 'zn', sub: 'status' },
    { program: 'zn', sub: 'bogus' },
  ]);
});

test('a command inside $(...) loses its closing parenthesis and quote', () => {
  assert.deepEqual(commandsInLine('echo $(zn status)'), [{ program: 'zn', sub: 'status' }]);
  assert.deepEqual(commandsInLine('TOKEN=$(zn --json status)'), [{ program: 'zn', sub: 'status' }]);
  assert.deepEqual(commandsInLine('echo "$(zn-gate check)"'), [{ program: 'zn-gate', sub: 'check' }]);
});

test('a command with no subcommand, such as a version flag, is not checked against cli.md', () => {
  assert.deepEqual(checkExamples(CLI, [{ name: 'a.md', text: '```sh\nzn --version\n```\n' }]).problems, []);
});

test('arguments on a continuation line are not read as a command', () => {
  assert.deepEqual(checkExamples(CLI, [{ name: 'a.md', text: '```sh\nzn init \\\n  zn ghost\n```\n' }]).problems, []);
});

test('a command documented only by a four-hash heading is documented', () => {
  assert.deepEqual([...documentedCommands('#### `audit run`\n')], ['audit']);
});

test('an empty command list in cli.md fails every example that runs a command', () => {
  const r = checkExamples('# Ref\n', [{ name: 'docs/examples/a.md', text: '```sh\nzn status\n```\n' }]);
  assert.equal(r.problems.length, 1);
});

test('the command fails on a missing file or folder, an empty folder, a folder with no command headings and a bad page', () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-docs-examples-commands.mjs');
  const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const d = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'docexamples-'));
  const cli = path.join(d, 'cli.md');
  const dir = path.join(d, 'examples');
  try {
    fs.mkdirSync(dir);
    fs.writeFileSync(cli, CLI);
    const noCli = run([path.join(d, 'missing.md'), dir]);
    assert.equal(noCli.status, 1);
    assert.match(noCli.stderr, /ENOENT/);
    const noDir = run([cli, path.join(d, 'nothere')]);
    assert.equal(noDir.status, 1);
    assert.match(noDir.stderr, /ENOENT/);
    const emptyDir = run([cli, dir]);
    assert.equal(emptyDir.status, 1);
    assert.match(emptyDir.stderr, /no example pages/);
    fs.writeFileSync(path.join(dir, 'a.md'), '```sh\nzn init\nzn secret set\n```\n');
    assert.equal(run([cli, dir]).status, 0);
    fs.writeFileSync(path.join(dir, 'bad.md'), '```sh\nzn ghost\n```\n');
    const bad = run([cli, dir]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /bad\.md:2: "zn ghost" has no entry/);
    fs.writeFileSync(path.join(dir, 'bad.md'), `\`\`\`sh\n${'zn init\n'.repeat(5000)}zn ghost\n\`\`\`\n`);
    const large = run([cli, dir]);
    assert.equal(large.status, 1);
    assert.match(large.stderr, /bad\.md:5002: "zn ghost"/);
    fs.writeFileSync(cli, '# Ref\n\ntext only\n');
    const noHeadings = run([cli, dir]);
    assert.equal(noHeadings.status, 1);
    assert.match(noHeadings.stderr, /no command headings/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
