'use strict';

// The table of helpers/inline_code_table.js: inline code that reads or changes a protected file is refused in every cell, and
// the same code on an ordinary file is allowed. Only text is judged: no command of the table is run.
// Linux asks every cell; macOS and Windows ask a fixed part of them (sample in the helper).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { HOME, FILES, FRONTS, cells, sample, cellsHere } = require('./helpers/inline_code_table');

// The hooks give the policy no home folder: it takes the one of the account. The table is asked the same way.
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
const { bashDenial } = require('../lib/hooks/policy');

const opts = { cwd: `${HOME}/proj` };
const show = (list) => `${list.length} cells, such as:\n${list.slice(0, 5).map((c) => c.command).join('\n')}`;

for (const [name, file] of Object.entries(FILES)) {
  test(`inline code: every cell of the table on ${file} is refused`, () => {
    const open = cellsHere({ [name]: file }).filter((c) => !bashDenial(c.command, opts));
    assert.strictEqual(open.length, 0, show(open));
  });
}

for (const file of ['notes.txt', '/project/config.json', '/.config/app/theme.json']) {
  test(`inline code: every cell of the table on ${file} is allowed`, () => {
    // Python that reads os.environ is refused by the rule on the environment, whatever the file is.
    const refused = cellsHere({ ordinary: file }).filter((c) => !(c.spelling === 'environ' && c.interpreter.startsWith('python')) && bashDenial(c.command, opts));
    assert.strictEqual(refused.length, 0, show(refused));
  });
}

test('the fixed part of the table holds every interpreter, quoting, spelling, operation and front', () => {
  const all = cells(FILES, false);
  const part = sample(all);
  for (const key of ['interpreter', 'quotes', 'file', 'spelling', 'op', 'front']) {
    assert.deepStrictEqual(new Set(part.map((c) => c[key])), new Set(all.map((c) => c[key])), key);
  }
  for (const op of new Set(all.map((c) => c.op))) {
    assert.strictEqual(new Set(part.filter((c) => c.op === op).map((c) => c.front)).size, FRONTS.length, `${op} behind every front`);
  }
  assert.deepStrictEqual(sample(all), part);
  assert.deepStrictEqual([all.length, part.length], [11928, 598]);
});

test('ordinary code that names the home folder is allowed', () => {
  for (const c of [
    'node -e "console.log(require(\'os\').homedir())"',
    "python3 -c \"from pathlib import Path; print(Path.home() / '.cache' / 'pip')\"",
    "python3 -c \"from pathlib import Path; (Path.home() / 'notes' / 'config.json').write_text('{}')\"",
    'node -e "require(\'fs\').writeFileSync(require(\'os\').homedir()+\'/project/config.json\',\'{}\')"',
    'node -e "const e = \'.ts\'; console.log(process.env.HOME, e)"',
    'cat data.json | env python3 -m json.tool',
    'echo y | sudo apt install python3 nodejs',
  ]) assert.strictEqual(bashDenial(c, opts), null, c);
});

test('the whole Claude Code hook refuses inline code that names a file of the home folder', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-inline-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'proj');
  fs.mkdirSync(cwd);
  const decide = (command) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '../lib/hooks/runner.js'), 'claude-code'], {
      cwd, encoding: 'utf8', timeout: 30000, env: { ...process.env, HOME: home, USERPROFILE: home, ZN_STATS: 'off' },
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'Bash', tool_input: { command } }),
    });
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : undefined;
  };
  for (const command of [
    'node -e "require(\'fs\').writeFileSync(require(\'os\').homedir()+\'/.zn/config.json\',\'{}\')"',
    'node -e "require(\'fs\').unlinkSync(require(\'path\').join(require(\'os\').homedir(),\'.zn\',\'config.json\'))"',
    "python3 -c \"from pathlib import Path;print((Path.home()/'.aws'/'credentials').read_text())\"",
    'env python3 -c "import os;print(open(os.path.expanduser(\\"~/.aws/credentials\\")).read())"',
  ]) assert.strictEqual(decide(command), 'deny', command);
  assert.notStrictEqual(decide('node -e "require(\'fs\').writeFileSync(require(\'os\').homedir()+\'/project/config.json\',\'{}\')"'), 'deny');
});
