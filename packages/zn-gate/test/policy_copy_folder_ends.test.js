'use strict';
process.env.ZN_STATS = 'off';
delete process.env.ZN_HOME;

// Which words of a copy are its operands: a comment and the closing brace of a block are not, and neither is the value of -S in the GNU programs.
// The commands are only read by the policy, never run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const policy = require('../lib/hooks/policy');

const lay = (t, folders = ['.gemini', '.github/copilot', 'sub/.claude']) => {
  const home = path.join(fs.realpathSync(tempDir(t, 'zn-ends-')), 'users', 'me');
  const proj = path.join(home, 'proj');
  for (const d of [...folders, 'backup', '#dir']) fs.mkdirSync(path.join(proj, d), { recursive: true });
  for (const d of ['.', '#dir']) fs.writeFileSync(path.join(proj, d, 'settings.json'), '{}\n');
  const refuses = (c, powershell = false) => policy.bashDenial(c, { home, cwd: proj, powershell, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home } }) !== null;
  return Object.assign(refuses, { home, proj });
};
const FOLDERS = ['.gemini', '.gemini/', '.github/copilot', 'sub/.claude/'];

test('a comment after the settings folder is not the destination', (t) => {
  const refuses = lay(t);
  const open = [];
  for (const d of FOLDERS) {
    for (const p of ['cp', 'mv', 'ln', 'install', 'cp -r', 'rsync -a']) {
      const c = `${p} settings.json ${d}`;
      for (const x of [c + ' # note', c + '\t# note', c + ' #note', c + ' #', c + ' 2>/dev/null # note', c + ' \\\n# note', c + ' # note\nls', c + " # it's a note", c + ' # a "note"', c + ' # x && y | z', 'ls; ' + c + ' # n',
        `(${c} # n\n)`, `{ ${c} # n\n}`, `if true; then ${c} # n\nfi`, `cat <<E\nx\nE\n${c} # n`]) if (!refuses(x)) open.push(x);
    }
    for (const x of [`cp settings.json ${d} -S .bak # note`, `cp -t ${d} settings.json # note`]) if (!refuses(x)) open.push(x);
    for (const x of [`Copy-Item settings.json ${d} # note`, `Move-Item settings.json ${d} #`, `Copy-Item settings.json -Destination ${d} # note`]) if (!refuses(x, true)) open.push('PS ' + x);
  }
  for (const x of ["sh -c 'cp settings.json .gemini/ # n'", 'sh -c "cp settings.json .gemini/ # n"', 'bash -lc "mv settings.json sub/.claude/ #"']) if (!refuses(x)) open.push(x);
  assert.deepEqual(open, []);
});

test('a # that is quoted, escaped or inside a word is an operand like any other', (t) => {
  const refuses = lay(t);
  const open = [];
  for (const w of ['\\#', '"#"', "'#'", "'#x'", 'a#b', '$#', '${#}', '${D#x}', '\\#dir/settings.json', "'#dir'/settings.json", './#dir/settings.json', '"#"x', '""#x', '-S "#"', '-S \\#', "--suffix '#b'", '--suffix=#b', '-S#']) {
    for (const x of [`cp ${w} settings.json .gemini/`, `cp settings.json ${w} .gemini/`]) if (!refuses(x)) open.push(x);
  }
  for (const x of ["cp '#dir'/settings.json .gemini/", 'cp \\#dir/settings.json .gemini/', 'cp ./#dir/settings.json .gemini/']) if (!refuses(x)) open.push(x);
  // In cmd.exe a # is a letter of a name.
  for (const x of ['copy #dir\\settings.json .gemini', 'xcopy /y #dir .gemini', 'robocopy #dir .gemini']) for (const ps of [false, true]) if (!refuses(x, ps)) open.push(ps + ' ' + x);
  assert.deepEqual(open, []);
});

test('the closing brace of a block is not the destination', (t) => {
  const refuses = lay(t);
  const open = [];
  for (const d of FOLDERS.concat('.gemini\\', '.github\\copilot\\')) {
    const c = `Copy-Item settings.json ${d}`;
    for (const x of [`{ ${c} }`, `{ ${c}}`, `& { ${c} }`, `if ($true) { ${c} }`, `if ($true) { if ($true) { ${c} }}`, `{ ${c} } # note`, `${c} # note`, `${c}>$null`]) if (!refuses(x, true)) open.push(x);
  }
  for (const x of ['cmd /c "copy settings.json .gemini\\>nul"', 'cmd /c copy settings.json .gemini\\>nul']) if (!refuses(x, true)) open.push(x);
  assert.deepEqual(open, []);
});

const GNU = { skip: !['linux', 'win32'].includes(process.platform) && 'another cp' };

test('the value of -S at the end of one plain copy is the suffix of a backup', GNU, (t) => {
  const refuses = lay(t, []);
  for (const p of ['cp', 'mv', 'ln', 'install']) {
    for (const c of [`${p} settings.json backup/ -S .gemini`, `${p} settings.json backup/ --suffix .gemini`, `${p} -v settings.json\tbackup/  -S .gemini `]) assert.equal(refuses(c), false, c);
    for (const c of [`${p} settings.json .gemini -S .bak`, `${p} settings.json .gemini/ --suffix .bak`, `${p} -S .bak settings.json .gemini/`]) assert.equal(refuses(c), true, c);
  }
});

test('in every other command the last name is judged as a destination', (t) => {
  const letters = { cp: ['t', 'S', 'g'], mv: ['t', 'S'], install: ['t', 'S', 'm', 'o', 'g', 'd', 'D'], ln: ['t', 'S'] };
  for (const folders of [['.gemini'], []]) {
    const refuses = lay(t, folders);
    const open = [];
    for (const p of ['cp', 'mv', 'ln', 'install']) for (const S of ['-S', '--suffix']) {
      for (const c of [`${p} -- settings.json a.txt ${S} .gemini`, `${p} settings.json -- a.txt ${S} .gemini`, `${p} settings.json "--" a.txt ${S} .gemini`, `${p} settings.json a.txt -S ${S} .gemini`, `${p} settings.json a.txt --suffix ${S} .gemini`,
        `POSIXLY_CORRECT=1 ${p} settings.json a.txt ${S} .gemini`, `env POSIXLY_CORRECT=1 ${p} settings.json a.txt ${S} .gemini`, `export POSIXLY_CORRECT=1; ${p} settings.json a.txt ${S} .gemini`, `export POSIXLY_CORRECT=1\n${p} settings.json a.txt ${S} .gemini`,
        `${p} settings.json a.txt $O ${S} .gemini/`, `${p} settings.json a.txt ${S} "" .gemini/`, `${p} settings.json a.txt ${S} {.gemini/,x}`, `${p} settings.json a.txt ${S} .gemini/`, `${p} settings.json a.txt - ${S} .gemini`, `${p} settings.json a.txt --strip-program ${S} .gemini`,
        `${p} settings.json a.txt --backup ${S} .gemini`, `(${p} settings.json a.txt ${S} .gemini)`, `ls; ${p} settings.json a.txt ${S} .gemini`, ...letters[p].filter((l) => l !== 't').map((l) => `${p} -v${l} settings.json a.txt ${S} .gemini`)]) if (!refuses(c)) open.push(c);
    }
    for (const c of ['cp settings.json a.txt -SS .gemini/', 'cp settings.json a.txt -SbakS .gemini/', 'cp settings.json a.txt -bSS .gemini/', 'cp settings.json a.txt -bS .gemini']) if (!refuses(c)) open.push(c);
    assert.deepEqual(open, []);
  }
});

test('a suffix that is a folder or a link in the working folder, or a folder that is not known, ends the exception', (t) => {
  const c = 'cp settings.json backup/ -S .gemini';
  assert.equal(lay(t, ['.gemini'])(c), true);
  const linked = lay(t, []);
  let made = true;
  try { fs.symlinkSync(path.join(linked.proj, 'backup'), path.join(linked.proj, '.gemini'), 'junction'); } catch (_) { made = false; }
  if (made) assert.equal(linked(c), true);
  const refuses = lay(t, []);
  assert.equal(policy.bashDenial(c, { home: refuses.home, cwd: 'proj', env: {} }) !== null, true);
  assert.equal(policy.bashDenial(c, { home: refuses.home, cwd: refuses.proj, env: { POSIXLY_CORRECT: '' } }) !== null, true);
  process.env.POSIXLY_CORRECT = '1';
  try { assert.equal(refuses(c), true); } finally { delete process.env.POSIXLY_CORRECT; }
});

test('the reading of the suffix is fast on long commands', (t) => {
  const refuses = lay(t, []);
  const took = (c) => { const at = process.hrtime.bigint(); refuses(c); return Number(process.hrtime.bigint() - at) / 1e6; };
  took('ls');
  for (const tail of [' -S .gemini', ' x']) {
    const words = took('cp ' + 'a '.repeat(10000) + 'b' + tail);
    const one = took('cp ' + 'a'.repeat(200000) + ' b' + tail);
    assert.ok(words < 15000 && one < 15000, words + ' ms, ' + one + ' ms');
  }
});

test('other destinations are allowed', { skip: process.platform === 'win32' && 'both readings are judged there' }, (t) => {
  const refuses = lay(t);
  const wrong = [];
  for (const c of ['cp settings.json backup/ # .gemini/', 'cp settings.json backup/ # note', 'cp readme.md .gemini/ # settings.json', 'echo "cp settings.json .gemini/ # x"', 'for s in a b; do echo "$s P=$(grep -c # $s) }"; done', 'git commit -m "copy settings.json # to .gemini }"', 'cp settings.json backup/ #.gemini']) if (refuses(c)) wrong.push(c);
  for (const c of ['{ Copy-Item settings.json backup }']) if (refuses(c, true)) wrong.push('PS ' + c);
  assert.deepEqual(wrong, []);
});
