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

const lay = (t) => {
  const home = path.join(fs.realpathSync(tempDir(t, 'zn-ends-')), 'users', 'me');
  const proj = path.join(home, 'proj');
  for (const d of ['.gemini', '.github/copilot', 'sub/.claude', 'backup', '#dir']) fs.mkdirSync(path.join(proj, d), { recursive: true });
  for (const d of ['.', '#dir']) fs.writeFileSync(path.join(proj, d, 'settings.json'), '{}\n');
  return (c, powershell = false) => policy.bashDenial(c, { home, cwd: proj, powershell, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home } }) !== null;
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

test('the suffix of a backup is not a destination, and the folder before it still is', { skip: !['linux', 'win32'].includes(process.platform) && 'another cp' }, (t) => {
  const refuses = lay(t);
  for (const p of ['cp', 'mv', 'ln', 'install']) {
    for (const o of ['-S .gemini', '--suffix .gemini', '-bS .gemini']) assert.equal(refuses(`${p} settings.json backup/ ${o}`), false, p + ' ' + o);
    for (const c of [`${p} settings.json .gemini/ -S .bak`, `${p} -S .bak settings.json .gemini/`, `${p} settings.json -S .bak .gemini/`, `${p} settings.json backup/ -v .gemini/`, `${p} settings.json -S .bak -t .gemini`, `${p} settings.json x -S .bak .gemini/`]) assert.equal(refuses(c), true, c);
  }
});

test('other destinations are allowed', { skip: process.platform === 'win32' && 'both readings are judged there' }, (t) => {
  const refuses = lay(t);
  const wrong = [];
  for (const c of ['cp settings.json backup/ # .gemini/', 'cp settings.json backup/ # note', 'cp readme.md .gemini/ # settings.json', 'echo "cp settings.json .gemini/ # x"', 'for s in a b; do echo "$s P=$(grep -c # $s) }"; done', 'git commit -m "copy settings.json # to .gemini }"', 'cp settings.json backup/ #.gemini']) if (refuses(c)) wrong.push(c);
  for (const c of ['{ Copy-Item settings.json backup }']) if (refuses(c, true)) wrong.push('PS ' + c);
  assert.deepEqual(wrong, []);
});
