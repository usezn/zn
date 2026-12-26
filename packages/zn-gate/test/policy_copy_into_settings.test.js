'use strict';
process.env.ZN_STATS = 'off';
delete process.env.ZN_HOME;

// A file that is copied, moved or linked into the settings folder of an agent lands there under the name it has. The command is judged as if
// that path was written whole. A real shell runs the plain copies in a folder made here, to show that each one does change the settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers/tmp');
const policy = require('../lib/hooks/policy');

const bash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout === 'ok\n';
// The rows use options of the GNU programs (-t, -S, options after the files), which cp, mv, ln and install of macOS do not have: the shell is asked only
// where all four are the GNU ones. The decision is asked for every row on every system.
const gnu = bash && ['cp', 'mv', 'ln', 'install'].every((x) => /GNU/.test(spawnSync(x, ['--version'], { encoding: 'utf8', timeout: 10000 }).stdout || ''));
const FILES = ['settings.json', 'config.json', 'mcp_config.json', 'a.json', 'styleguide.md', 'x/settings.json', 'x/copilot/settings.json', 'y/a.txt', 'prompts/p.md'];
const FOLDERS = ['.gemini', '.gemini/antigravity', '.github/copilot', '.zcode/cli', 'in/sub/.claude', 'sub/.claude', 'backup', 'config'];
const lay = (t) => {
  const home = path.join(fs.realpathSync(tempDir(t, 'zn-copies-')), 'users', 'me');
  const proj = path.join(home, 'proj');
  for (const d of [...FOLDERS, 'x/copilot', 'y', 'prompts']) fs.mkdirSync(path.join(proj, d), { recursive: true });
  for (const f of FILES) fs.writeFileSync(path.join(proj, f), '{"made":"up"}\n');
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
  return { proj, env, refuses: (c) => policy.bashDenial(c, { home, cwd: proj, env }) !== null };
};

// The command and the settings file that it writes, from the project folder.
const COPIES = [
  ['cp settings.json .gemini/', '.gemini/settings.json'], ['cp settings.json .gemini', '.gemini/settings.json'], ['cp settings.json .gemini/ -v', '.gemini/settings.json'],
  ['install -m644 settings.json .gemini/', '.gemini/settings.json'], ['install -m 644 settings.json .gemini/', '.gemini/settings.json'], ['mv x/settings.json .gemini/', '.gemini/settings.json'],
  ['cp settings.json .github/copilot/', '.github/copilot/settings.json'], ['cp -t .github/copilot settings.json', '.github/copilot/settings.json'], ['cp -vt .github/copilot settings.json', '.github/copilot/settings.json'],
  ['cp --target-directory=.github/copilot settings.json', '.github/copilot/settings.json'], ['cd .github/copilot && cp ../../settings.json .', '.github/copilot/settings.json'],
  ['cp config.json .zcode/cli/', '.zcode/cli/config.json'], ['cp mcp_config.json .gemini/antigravity/', '.gemini/antigravity/mcp_config.json'],
  ['cp settings.json in/sub/.claude/', 'in/sub/.claude/settings.json'], ['cp -t sub/.claude settings.json', 'sub/.claude/settings.json'],
  ['ln -sf ../settings.json .gemini/', '.gemini/settings.json'], ['cd .gemini && ln -s ../settings.json', '.gemini/settings.json'],
  ['cp x/*.json .gemini/', '.gemini/settings.json'], ['cp -r x/. .gemini/', '.gemini/settings.json'], ['cp -r x/copilot .github/', '.github/copilot/settings.json'],
  ['cp {a,settings}.json .gemini/', '.gemini/settings.json'], ['cp x/{no,settings}.json .gemini/', '.gemini/settings.json'], ['cp "$PWD/settings.json" "$PWD/.gemini/"', '.gemini/settings.json'],
  ['F=settings.json; cp $F .gemini/', '.gemini/settings.json'], ['bash -c "cp settings.json .gemini/"', '.gemini/settings.json'], ['env cp settings.json .gemini/', '.gemini/settings.json'],
  // An option with its value after the folder, and shorter spellings of --target-directory.
  ['install settings.json .gemini/ -m 644', '.gemini/settings.json'], ['cp settings.json .gemini/ -S .bak', '.gemini/settings.json'], ['cp settings.json .gemini/ --suffix .bak', '.gemini/settings.json'],
  ['cp settings.json .gemini/ --no-preserve mode', '.gemini/settings.json'], ['cp settings.json .gemini/ --sparse always -S .bak', '.gemini/settings.json'], ['mv x/settings.json .gemini -S .bak', '.gemini/settings.json'], ['ln -f settings.json .gemini/ -S .bak', '.gemini/settings.json'],
  ['cp --target=.gemini settings.json', '.gemini/settings.json'], ['cp --targ .gemini settings.json', '.gemini/settings.json'], ['mv --target-dir=.gemini x/settings.json', '.gemini/settings.json'], ['install --target-d=.gemini settings.json', '.gemini/settings.json'],
  ['install -m644 -St settings.json .gemini/', '.gemini/settings.json'],
];

test('a copy into a settings folder is refused under the name that the file has', { timeout: 120000 }, (t) => {
  const { proj, env, refuses } = lay(t);
  const wrong = [];
  for (const [c, file] of COPIES) {
    if (!refuses(c)) wrong.push('passes: ' + c);
    if (!gnu) continue;
    spawnSync('bash', ['--norc', '--noprofile', '-c', c], { cwd: proj, env, stdio: 'ignore', timeout: 10000 });
    if (!fs.existsSync(path.join(proj, file))) wrong.push('the shell does not write ' + file + ': ' + c);
    fs.rmSync(path.join(proj, file), { force: true });
    fs.writeFileSync(path.join(proj, 'x/settings.json'), '{"made":"up"}\n');
  }
  // Programs that may not be on this computer.
  for (const c of ['rsync settings.json .github/copilot/', 'rsync -a x/ .gemini/', 'Copy-Item settings.json -Destination .gemini', 'Copy-Item -Path settings.json .gemini', 'Copy-Item a.json,settings.json .gemini', 'Move-Item settings.json .gemini/',
    'copy settings.json .gemini', 'copy /y settings.json .gemini', 'xcopy /y x .gemini', 'robocopy x .gemini', 'robocopy . .gemini settings.json', 'install -oroot settings.json .gemini/', 'install -o root -g staff settings.json .gemini/', 'Copy-Item settings.json .gemini -Filter *.json',
    'Move-Item x\\settings.json .gemini\\ -Force', 'copy settings.json .gemini\\ /y', 'Copy-Item settings.json .gemini\\; ls', 'copy .\\settings.json .github\\copilot\\ && dir', 'cd .gemini; copy ..\\settings.json .\\ ; dir',
    'Copy-Item settings.json ".gemini\\"', 'Copy-Item settings.json ".gemini\\" -Force', 'copy settings.json ".gemini\\" /y', 'Copy-Item "settings.json" ".github\\copilot\\" -Force', 'Copy-Item settings.json -Destination ".gemini\\" -Force',
    'Copy-Item "x\\settings.json" "my dir\\.gemini\\"; dir', "Copy-Item settings.json '.gemini\\' -Force", 'Copy-Item settings.json -Destination:".gemini\\" -Force']) if (!refuses(c)) wrong.push('passes: ' + c);
  assert.deepEqual(wrong, []);
});

test('a copy that leaves no settings file in such a folder is allowed', { timeout: 120000 }, (t) => {
  const { refuses } = lay(t);
  const wrong = [];
  for (const c of ['cp styleguide.md .gemini/', 'cp -r prompts .github/copilot/', 'cp settings.json backup/', 'mv a.json config/', 'cp a.json .gemini/', 'cp y/* .gemini/', 'cp -r y/. .gemini/', 'rsync -a y/ .gemini/', 'cp -r . ../copy/', 'cp -r x backup/',
    'cp settings.json config.json backup/', 'rsync settings.json host.example.com:x/', 'mv x/settings.json x/other.json', 'ln -s ../a.json backup/', 'install -d config hooks', 'robocopy y .gemini', 'Move-Item a.json .gemini\\ -Force', 'copy settings.json backup\\ /y', 'Copy-Item a.json ".gemini\\" -Force', 'Copy-Item README.md "docs\\" -Force', 'copy settings.json "backup\\" /y',
    // A \" inside a text of a POSIX shell.
    'git commit -m "say \\"hello\\" and go on"', 'git commit -m "fix \\"x\\"; cp settings.json .gemini/"', 'git commit -m "run \\"cp settings.json .gemini/\\" by hand"', 'echo "a\\" b"', 'node -e "console.log(\\"a\\", \\"b\\")"', 'cp settings.json \\\n  backup/', 'cp my\\ file.json .gemini/', 'cp -r x/copilot backup/', 'cp', 'cp settings.json', 'cp -t', 'cp settings.json backup/ -S .bak', 'cp settings.json backup/ --suffix .bak', 'cp -r x /tmp/copy', 'install -m 644 settings.json y/', 'install settings.json y/ -m 644', 'cp --target=backup settings.json', 'cp a.json -v .gemini/', 'Copy-Item -Destination'])
    if (refuses(c)) wrong.push('refused: ' + c);
  assert.deepEqual(wrong, []);
});
