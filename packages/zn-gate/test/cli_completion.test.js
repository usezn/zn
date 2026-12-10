'use strict';
// `zn-gate completion <shell>` prints a completion script built from `zn-gate --help`.
// Every command and flag the help shows must be in each script, the scripts must parse in
// their shell when it is installed, and the command writes nothing.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const SHELLS = ['bash', 'zsh', 'fish', 'powershell'];
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-completion-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

function run(args, input = '') {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', input, timeout: 20000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn'), ZN_LOCAL_ONLY: 'true', NO_COLOR: '1' },
  });
}

const help = run(['--help']).stdout;

// Command names and flags as the help prints them: the name field of each entry, and every flag.
function helpNames() {
  const names = new Set();
  let section = '';
  for (const line of help.split('\n')) {
    const h = /^([A-Z][A-Za-z -]*?)(?: \(.*\))?:\s*$/.exec(line);
    if (h) { section = h[1]; continue; }
    if (/^(USAGE|EXAMPLES)$|OPTIONS$/.test(section)) continue;
    const m = /^ {2}([a-z][a-z-]*(?:, [a-z][a-z-]*)*)(?= |$)/.exec(line);
    if (m) m[1].split(', ').forEach((n) => names.add(n));
  }
  return names;
}
function helpFlags() {
  const flags = new Set();
  for (const f of help.match(/(?<![\w-])--[A-Za-z][A-Za-z0-9-]*/g) || []) flags.add(f);
  flags.delete('--version'); // only in the text of check (agent --version) and as -V/--version of version
  return flags;
}

const scripts = {};
for (const sh of SHELLS) {
  const r = run(['completion', sh]);
  scripts[sh] = r.stdout;
  test(`completion ${sh}: exit 0, a script on stdout, nothing on stderr`, () => {
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stderr, '');
    assert.ok(r.stdout.length > 500);
  });
}

test('the help lists the completion command', () => {
  assert.ok(helpNames().has('completion'));
});

for (const sh of SHELLS) {
  test(`${sh}: every command of the help is in the script`, () => {
    const missing = [...helpNames()].filter((n) => !new RegExp('(^|[^A-Za-z-])' + n.replace(/-/g, '\\-') + '([^A-Za-z-]|$)').test(scripts[sh]));
    assert.deepStrictEqual(missing, []);
  });
  test(`${sh}: every long flag of the help is in the script`, () => {
    const missing = [...helpFlags()].filter((f) => {
      // fish writes a long flag as "-l name"
      const re = sh === 'fish' ? new RegExp('-l ' + f.slice(2).replace(/-/g, '\\-') + '(\\s|$)') : new RegExp(f.replace(/-/g, '\\-') + '([^A-Za-z-]|$)');
      return !re.test(scripts[sh]);
    });
    assert.deepStrictEqual(missing, []);
  });
  test(`${sh}: the agent names are in the script`, () => {
    for (const a of require('../lib/agents').listAdapters()) assert.ok(scripts[sh].includes(a), a);
  });
}

function tool(cmd) {
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
  return r.error ? false : true;
}

test('bash script passes bash -n', { skip: !tool('bash') }, () => {
  const f = path.join(home, 'c.bash');
  fs.writeFileSync(f, scripts.bash);
  const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('bash script completes a command and the agents of hooks install', { skip: !tool('bash') }, () => {
  const f = path.join(home, 'c2.bash');
  fs.writeFileSync(f, scripts.bash);
  const code = [
    'source ' + JSON.stringify(f),
    'COMP_WORDS=(zn-gate sec); COMP_CWORD=1; _zn_gate_complete; echo "A:${COMPREPLY[*]}"',
    'COMP_WORDS=(zn-gate hooks install cl); COMP_CWORD=3; _zn_gate_complete; echo "B:${COMPREPLY[*]}"',
    'COMP_WORDS=(zn-gate secret ""); COMP_CWORD=2; _zn_gate_complete; echo "C:${COMPREPLY[*]}"',
  ].join('\n');
  const r = spawnSync('bash', ['-c', code], { encoding: 'utf8' });
  assert.match(r.stdout, /A:secret secrets-mcp/);
  assert.match(r.stdout, /B:claude-code/);
  assert.match(r.stdout, /C:.*\blist\b.*\bset\b/);
});

test('zsh script passes zsh -n', { skip: !tool('zsh') }, () => {
  const f = path.join(home, 'c.zsh');
  fs.writeFileSync(f, scripts.zsh);
  const r = spawnSync('zsh', ['-n', f], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('fish script passes fish --no-execute', { skip: !tool('fish') }, () => {
  const f = path.join(home, 'c.fish');
  fs.writeFileSync(f, scripts.fish);
  const r = spawnSync('fish', ['--no-execute', f], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('powershell script registers a completer for zn-gate and zn', () => {
  assert.match(scripts.powershell, /Register-ArgumentCompleter -Native -CommandName 'zn-gate', 'zn'/);
});

test('the command writes no file', () => {
  const before = fs.readdirSync(home).sort();
  run(['completion', 'bash']);
  assert.deepStrictEqual(fs.readdirSync(home).sort(), before);
});

test('an unknown shell exits 2 and lists the four', () => {
  const r = run(['completion', 'tcsh']);
  assert.strictEqual(r.status, 2);
  assert.strictEqual(r.stdout, '');
  for (const sh of SHELLS) assert.ok(r.stderr.includes(sh));
});

test('no shell, or two, exits 2', () => {
  assert.strictEqual(run(['completion']).status, 2);
  assert.strictEqual(run(['completion', 'bash', 'zsh']).status, 2);
});

test('completion --help exits 0 on stdout', () => {
  const r = run(['completion', '--help']);
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /usage: zn-gate completion/);
  assert.strictEqual(r.stderr, '');
});

test('a command added to the help text shows up in the scripts', () => {
  const { generate } = require('../lib/completion');
  const fake = 'COMMANDS:\n  frobnicate <x>      Does a thing [--wobble N]\n';
  for (const sh of SHELLS) {
    const out = generate(sh, fake, ['agent-one']);
    assert.ok(out.includes('frobnicate'), sh);
    assert.ok(/wobble/.test(out), sh);
  }
});
