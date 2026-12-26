'use strict';
process.env.ZN_STATS = 'off';
delete process.env.ZN_HOME;

// Windows. The programs of Git Bash follow a link before they go up with "..", and Windows itself goes by the text: a command is judged at
// both places. Made-up values; the commands are only text given to the check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const policy = require('../lib/hooks/policy');
const { getAdapter } = require('../lib/agents');
const { handle } = require('../lib/hooks/runner');
const fakeEngine = require('./helpers/fake_engine');
const { createFakeVault } = require('./helpers/fake_vault');

const skip = process.platform !== 'win32' && 'Windows only';

function tree(t) {
  const home = fs.realpathSync.native(tempDir(t, 'zn-wl-'));
  const at = (...n) => path.join(home, ...n);
  for (const d of ['proj/in', 'other/deep', '.zn/state']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(at('other/.env'), 'DATABASE_PASSWORD=made-up-value-0123456789\n');
  fs.writeFileSync(at('other/notes.txt'), 'x\n');
  fs.writeFileSync(at('.zn/config.json'), '{}\n');
  fs.symlinkSync(at('other/deep'), at('proj/s'), 'junction');
  fs.symlinkSync(at('.zn/state'), at('proj/z'), 'junction');
  return { home, cwd: at('proj'), env: { HOME: home, USERPROFILE: home }, at };
}

test('a command that goes up after a link is judged where Git Bash opens the file', { skip }, (t) => {
  const o = tree(t);
  const drive = '/' + o.cwd[0].toLowerCase() + o.cwd.slice(2).replace(/\\/g, '/');
  for (const c of ['cat s/../.env', 'cat < s/../.env', 'cat ~/proj/s/../.env', 'cat $HOME/proj/s/../.env', 'cat "$HOME/proj/s/../.env"', 'cat ' + drive + '/s/../.env', 'cd in && cat ../s/../.env',
    'cat z/../config.json', 'echo x > z/../config.json', 'rm -rf ~/proj/z/../state']) assert.equal(typeof policy.bashDenial(c, o), 'string', c);
  for (const c of ['cat s/../notes.txt', 'cat ~/proj/s/../notes.txt', 'echo x > s/../notes.txt', 'cd in && cat ../s/../notes.txt', 'cat in/../notes.txt']) assert.equal(policy.bashDenial(c, o), null, c);
});

test('a command of PowerShell or cmd is judged at both places too, because it can start a Git Bash program', { skip }, (t) => {
  const o = { ...tree(t), powershell: true };
  for (const c of ['bash -c "cat s/../.env"', 'cat.exe s/../.env', "& 'C:\\Program Files\\Git\\usr\\bin\\cat.exe' s/../.env", 'Get-Content s\\..\\.env', 'cd in; cat.exe ../s/../.env',
    'Pop-Location; cd in; cat.exe ../s/../.env', 'cd nope; cd in; bash -c "cat ../s/../.env"', 'Set-Content z\\..\\config.json x']) assert.equal(typeof policy.bashDenial(c, o), 'string', c);
  for (const c of ['Get-Content s\\..\\notes.txt', 'cat.exe s/../notes.txt', 'Pop-Location; cd in; cat.exe ../s/../notes.txt', 'cd nope; cd in; bash -c "cat ../s/../notes.txt"']) assert.equal(policy.bashDenial(c, o), null, c);
});

test('the file tools go by the text, as Windows does', { skip }, (t) => {
  const o = tree(t);
  assert.equal(policy.readDenial(o.cwd + '\\s\\..\\.env', o), null);
  assert.deepEqual(policy.placesOf('s\\..\\.env', o.cwd), [path.join(o.cwd, '.env')]);
  fs.writeFileSync(path.join(o.cwd, '.env'), 'DATABASE_PASSWORD=made-up-value-0123456789\n');
  assert.equal(typeof policy.readDenial(o.cwd + '\\s\\..\\.env', o), 'string');
});

test('the working folder of a call is the one its text names', { skip }, async (t) => {
  const o = tree(t);
  const call = (command) => handle(getAdapter('claude-code'), { hook_event_name: 'PreToolUse', session_id: 's', cwd: o.cwd + '\\s\\..', tool_name: 'Bash', tool_input: { command } }, { engine: fakeEngine, vault: createFakeVault(), home: o.home });
  const r = await call('cat .env');
  assert.equal(r.event.cwd.toLowerCase(), o.cwd.toLowerCase());
  assert.notEqual(r.decision.decision, 'deny');
  fs.writeFileSync(path.join(o.cwd, '.env'), 'DATABASE_PASSWORD=made-up-value-0123456789\n');
  assert.equal((await call('cat .env')).decision.decision, 'deny');
});
