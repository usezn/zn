'use strict';
process.env.ZN_STATS = 'off';
// A wildcard in a folder name of a protected path (or right after a backslash separator) names the same protected path
// as the written-out form, so the two get the same verdict: PowerShell and Windows programs expand it, and so does a
// POSIX shell. Benign wildcards in the project and in ordinary home folders stay allowed. The policy is loaded once with
// Windows path rules and once with POSIX path rules, and the platform is set for each call; nothing is run and nothing
// is read from the real home folder (the home folders below do not exist).
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const LIB = path.join(__dirname, '..', 'lib') + path.sep;
function loadPolicy(flavor) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(LIB)) delete require.cache[k];
  const real = Module._load;
  Module._load = function (request) { return request === 'path' || request === 'node:path' ? flavor : real.apply(this, arguments); };
  try { return require('../lib/hooks/policy'); } finally {
    Module._load = real;
    for (const k of Object.keys(require.cache)) if (k.startsWith(LIB)) delete require.cache[k];
  }
}
const winPolicy = loadPolicy(path.win32);
const posixPolicy = loadPolicy(path.posix);

const WIN = { cwd: 'C:\\Users\\alice\\proj', home: 'C:\\Users\\alice', env: {} };
const POSIX = { cwd: '/home/alice/proj', home: '/home/alice', env: {} };
function verdict(policy, platform, cmd, opts) {
  const real = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try { return policy.bashDenial(cmd, opts) ? 'deny' : 'allow'; } finally {
    Object.defineProperty(process, 'platform', { value: real, configurable: true });
  }
}
const ps = (cmd) => verdict(winPolicy, 'win32', cmd, { ...WIN, powershell: true });
const winShell = (cmd) => verdict(winPolicy, 'win32', cmd, WIN);
const posixShell = (cmd) => verdict(posixPolicy, 'linux', cmd, POSIX);

// [written-out path relative to the home folder, its wildcard forms]
const WRITES = [
  ['.claude/plugins/p/hooks.json', ['.cl?ude/plugins/p/hooks.json', '.cl*/plugins/p/hooks.json', '.claude/pl*/p/hooks.json', '.claude/plug?ns/p/hooks.json', '*claude/plugins/p/hooks.json']],
  ['.claude/settings.json', ['.cl?ude/settings.json', '[.]claude/settings.json', '?claude/settings.json']],
  ['.codex/hooks.json', ['.co?ex/hooks.json', '.cod*/hooks.json']],
  ['.cursor/plugins/a.js', ['.cur*/plugins/a.js', '.cursor/plu?ins/a.js']],
  ['.gemini/config/plugins/a.js', ['.gem*/config/plugins/a.js', '.gemini/conf?g/plugins/a.js']],
  ['.zcode/cli/config.json', ['.zc?de/cli/config.json', '.zcode/c?i/config.json']],
  ['.config/opencode/plugins/a.js', ['.config/open*/plugins/a.js', '.conf?g/opencode/plugins/a.js']],
  ['.zn/vault.age', ['.z?/vault.age', '.z*/vault.age', '*zn/vault.age', '.zn/[v]ault.age']],
];
const READS = [
  ['.zn/config.json', ['.z?/config.json', '.zn/[c]onfig.json', '.zn/?onfig.json', '.zn/*config.json', '[.]zn/config.json']],
  ['.npmrc', ['*npmrc', '?npmrc', '[.]npmrc']],
  ['.pypirc', ['*pypirc', '?pypirc']],
  ['.aws/credentials', ['.a?s/credentials', '?aws/credentials', '.aws/[c]redentials']],
  ['.ssh/id_ed25519', ['.s?h/id_ed25519', '.ss*/id_ed25519']],
  ['.docker/config.json', ['.dock?r/config.json', '.docker/?onfig.json']],
  ['.gnupg/private-keys-v1.d/a.key', ['.gnu?g/private-keys-v1.d/a.key', '.gn*/private-keys-v1.d/a.key']],
];
const PS_WRITERS = [(p) => 'Set-Content -Path ' + p + ' -Value x', (p) => 'Set-Content ' + p + ' x', (p) => 'Add-Content ' + p + ' x',
  (p) => 'echo x | Out-File ' + p, (p) => 'echo x | Out-File -FilePath ' + p, (p) => 'echo x > ' + p, (p) => 'Copy-Item a.txt ' + p];
const PS_READERS = [(p) => 'Get-Content ' + p, (p) => 'gc -Path ' + p, (p) => 'type ' + p, (p) => 'Select-String -Pattern x -Path ' + p, (p) => 'sls x ' + p];
const SH_WRITERS = [(p) => 'echo x > ' + p, (p) => 'echo x | tee ' + p, (p) => 'cp a.txt ' + p];
const SH_READERS = [(p) => 'cat ' + p, (p) => 'grep x ' + p, (p) => 'cp ' + p + ' out.txt'];
const WIN_HOMES = [['C:\\Users\\alice', '\\'], ['C:/Users/alice', '/'], ['~', '\\'], ['$HOME', '\\']];
const POSIX_HOMES = ['/home/alice', '~', '$HOME'];

function checkPairs(rows, homes, cmds, judge, spell) {
  const wrong = [];
  for (const [plain, forms] of rows) for (const home of homes) for (const mk of cmds) {
    const plainCmd = mk(spell(home, plain));
    assert.equal(judge(plainCmd), 'deny', 'the written-out form must be refused: ' + plainCmd);
    for (const f of forms) {
      const cmd = mk(spell(home, f));
      if (judge(cmd) !== 'deny') wrong.push(cmd);
    }
  }
  assert.deepEqual(wrong, []);
}
const winSpell = ([h, sep], rel) => h + sep + rel.split('/').join(sep);
const posixSpell = (h, rel) => h + '/' + rel;

test('PowerShell writes to protected folders through a wildcard in a folder name are refused', () => {
  checkPairs(WRITES, WIN_HOMES, PS_WRITERS, ps, winSpell);
});

test('PowerShell reads of protected files through a wildcard after a backslash or in a folder name are refused', () => {
  checkPairs(READS, WIN_HOMES, PS_READERS, ps, winSpell);
});

test('a shell on Windows reads a backslash before a wildcard as a separator too', () => {
  checkPairs(READS.slice(0, 3), [WIN_HOMES[0]], SH_READERS, winShell, winSpell);
});

test('POSIX shell writes and reads through a wildcard in a protected folder name are refused', () => {
  checkPairs(WRITES, POSIX_HOMES, SH_WRITERS, posixShell, posixSpell);
  checkPairs(READS, POSIX_HOMES, SH_READERS, posixShell, posixSpell);
});

test('wildcards in the project and in ordinary home folders stay allowed', () => {
  const PS_ALLOW = ['Get-Content src\\*.js', 'gc .\\src\\*.js', 'gc C:\\Users\\alice\\proj\\src\\*.js', 'Get-Content .\\src\\[a]pp.js', 'Get-Content src\\?pp.js',
    'gc C:\\Users\\alice\\Documents\\*.txt', 'gc ~\\Documents\\notes?.txt', 'Get-Content C:\\Users\\alice\\Documents\\*notes.txt',
    'gc C:\\Users\\alice\\Documents\\*\\report.txt', 'Set-Content C:\\Users\\alice\\Documents\\*\\draft.txt x', 'Set-Content -Path C:\\Users\\alice\\proj\\out\\*.log -Value x',
    'Add-Content .\\logs\\*.log x', 'echo x | Out-File .\\build\\*.txt', 'Get-ChildItem C:\\Users\\alice\\proj\\src\\*', 'Copy-Item src\\*.js build\\',
    'gc C:\\Users\\alice\\proj\\.github\\workflows\\*.yml', 'Set-Content .\\.github\\workflows\\c?.yml x', 'Remove-Item build\\*.tmp'];
  const WIN_SHELL_ALLOW = ['cat src\\*.js', 'grep x src\\*.js', 'ls src\\[a]*', 'cat C:\\Users\\alice\\Documents\\*.txt', 'find . -name \\*.js'];
  const POSIX_ALLOW = ['cat src/*.js', 'cp src/*.js /home/alice/backup/', 'ls ~/Documents/*', 'cat ~/Documents/*/report.txt', 'echo x > ~/Documents/n?tes.txt',
    'find . -name \\*.js', 'grep x\\* file.txt', 'ls src/\\[a\\]*', 'cat /home/alice/proj/.github/workflows/*.yml', 'rm -f build/*.tmp'];
  for (const c of PS_ALLOW) assert.equal(ps(c), 'allow', c);
  for (const c of WIN_SHELL_ALLOW) assert.equal(winShell(c), 'allow', c);
  for (const c of POSIX_ALLOW) assert.equal(posixShell(c), 'allow', c);
});

test('wildcards through a long path, a device path or an administrative share of this machine are judged like the drive path', () => {
  const homes = [['\\\\?\\C:\\Users\\alice', '\\'], ['\\\\.\\C:\\Users\\alice', '\\'], ['\\\\localhost\\C$\\Users\\alice', '\\'],
    ['\\\\127.0.0.1\\c$\\Users\\alice', '\\'], ['//localhost/c$/Users/alice', '/'], ['//?/C:/Users/alice', '/']];
  const quoted = homes.map(([h, sep]) => ["'" + h, sep]);
  const quote = (spell) => (home, rel) => spell(home, rel) + "'";
  checkPairs(WRITES, homes, PS_WRITERS.slice(0, 3), ps, winSpell);
  checkPairs(READS, homes, PS_READERS.slice(0, 3), ps, winSpell);
  checkPairs(WRITES, quoted, PS_WRITERS.slice(0, 3), ps, quote(winSpell));
  checkPairs(READS, quoted, PS_READERS.slice(0, 3), ps, quote(winSpell));
  for (const c of ['gc \\\\?\\C:\\Users\\alice\\proj\\src\\*.js', 'gc \\\\localhost\\C$\\Users\\alice\\Documents\\*.txt',
    'Get-Content \\\\127.0.0.1\\c$\\Users\\alice\\proj\\src\\?pp.js', 'gc \\\\.\\C:\\Users\\alice\\proj\\*.md',
    'Set-Content -Path \\\\?\\C:\\Users\\alice\\proj\\out\\*.log -Value x', 'gc //localhost/c$/Users/alice/Documents/*/report.txt',
    'Add-Content \\\\localhost\\c$\\Users\\alice\\proj\\logs\\*.log x']) {
    assert.equal(ps(c), 'allow', c);
  }
});

test('an unquoted device-path prefix for a drive is read as the drive path', () => {
  const plain = ['Get-Content \\\\.\\C:\\Users\\alice\\.zn\\config.json', 'type \\\\.\\C:\\Users\\alice\\.npmrc',
    'Add-Content \\\\.\\C:\\Users\\alice\\.claude\\plugins\\p\\hooks.json x', 'Set-Content \\\\.\\C:\\Users\\alice\\.zn\\vault.age x',
    'echo x > \\\\.\\C:\\Users\\alice\\.cursor\\plugins\\a.js'];
  for (const c of plain) assert.equal(ps(c), 'deny', c);
  for (const c of ['gc \\\\.\\C:\\Users\\alice\\proj\\README.md', 'gc .\\src\\app.js', 'gc \\.\\src\\app.js']) assert.equal(ps(c), 'allow', c);
});
