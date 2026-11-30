'use strict';

// zn-gate uninstall plan text with Windows style paths that hold spaces, accented letters and a very long
// user name: every path is printed whole, as given, with its backslashes, and nothing is quoted, cut or
// wrapped. One case reads a real temporary folder with such a name. All paths and names are fake.

process.env.ZN_STATS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const uninstall = require('../lib/uninstall');
const { tempDir } = require('./helpers/tmp');

const { printPlan } = uninstall;

function fakeIo() {
  const chunks = [];
  return { io: { stdout: { write: (s) => { chunks.push(String(s)); return true; } } }, text: () => chunks.join(''), lines: () => chunks.join('').split('\n') };
}

const LONG_USER = 'Zoë Ñúñez-Gómez de la Peña ' + 'x'.repeat(180);
const HOME = 'C:\\Users\\' + LONG_USER;
const PROJECT = 'D:\\Mis Proyectos\\Café Été\\app de ejemplo';
const HEADER = ['', 'zn-gate uninstall: what zn-gate set up on this computer', ''];

function windowsPlan() {
  return {
    agents: [
      { id: 'claude-code', name: 'Claude Code', userHooks: HOME + '\\.claude\\settings.json', projectHooks: PROJECT + '\\.claude\\settings.json', plugin: HOME + '\\.claude\\plugins\\cache\\usezn\\zn-gate\\1.0.0' },
      { id: 'cursor', name: 'Cursor', userHooks: HOME + '\\.cursor\\hooks.json', projectHooks: null, plugin: null },
    ],
    wrapped: [
      { name: 'Éditeur Exemple', file: HOME + '\\AppData\\Roaming\\Éditeur Exemple\\mcp config.json', servers: 2, backup: HOME + '\\AppData\\Roaming\\Éditeur Exemple\\mcp config.json.zn-backup', unsafe: null },
      { name: 'Otro Editor', file: PROJECT + '\\.vscode\\mcp.json', servers: 1, backup: null, unsafe: null },
    ],
    launchers: [], shadowed: [PROJECT + '\\.env', PROJECT + '\\.env.local'],
    vault: { exists: true, home: HOME + '\\.zn', lines: [HOME + '\\.zn\\vault.db', HOME + '\\.zn\\audit log.txt'] },
  };
}

test('printPlan: Windows paths with spaces, accents and a long user name come out whole, line by line', () => {
  const f = fakeIo();
  printPlan(windowsPlan(), f.io);
  assert.deepEqual(f.lines(), [
    ...HEADER,
    'Will be removed:',
    '  Claude Code',
    '    - the zn-gate plugin (' + HOME + '\\.claude\\plugins\\cache\\usezn\\zn-gate\\1.0.0)',
    '    - zn\'s hooks for your user (and its "secrets" MCP server, if listed): ' + HOME + '\\.claude\\settings.json',
    '    - zn\'s hooks for this project: ' + PROJECT + '\\.claude\\settings.json',
    '  Cursor',
    '    - zn\'s hooks for your user (and its "secrets" MCP server, if listed): ' + HOME + '\\.cursor\\hooks.json',
    '  MCP servers wrapped by zn-gate init --wrap-mcp',
    '    - Éditeur Exemple (2 wrapped): ' + HOME + '\\AppData\\Roaming\\Éditeur Exemple\\mcp config.json goes back to the copy saved before wrapping (' + HOME + '\\AppData\\Roaming\\Éditeur Exemple\\mcp config.json.zn-backup); changes made to that file since are lost',
    '    - Otro Editor (1 wrapped): ' + PROJECT + '\\.vscode\\mcp.json has no saved copy, so it is left as it is: remove the "zn-gate shield" wrapping by hand',
    'Asked separately at the end (default no):',
    '  The vault in ' + HOME + '\\.zn: your stored secrets. Deleting it cannot be undone.',
    '  If you say yes, all of this is deleted:',
    '    - ' + HOME + '\\.zn\\vault.db',
    '    - ' + HOME + '\\.zn\\audit log.txt',
    'Left alone:',
    '  - ' + PROJECT + '\\.env holds zn markers instead of values. The values are in the vault; run `zn env unshadow` first if you want them back in the file.',
    '  - ' + PROJECT + '\\.env.local holds zn markers instead of values. The values are in the vault; run `zn env unshadow` first if you want them back in the file.',
    '',
  ]);
});

test('printPlan: the long user name is neither cut nor quoted, and accents keep their exact code points', () => {
  const f = fakeIo();
  printPlan(windowsPlan(), f.io);
  const t = f.text();
  // Each mention of the home folder keeps the full name.
  const count = t.split(HOME + '\\').length - 1;
  assert.equal(count, 8);
  assert.equal(t.includes('...'), false);
  assert.equal(t.includes('"' + HOME), false);
  assert.equal(t.includes('\'' + HOME), false);
  // Precomposed letters stay precomposed: the text is not normalized to another form.
  assert.ok(t.includes('Zo\u00eb \u00d1\u00fa\u00f1ez-G\u00f3mez de la Pe\u00f1a '));
  assert.equal(t.includes('o\u0308'), false);
  assert.equal(/\u001b\[/.test(t), false);
  // No forward slashes were put in place of the backslashes of a Windows path.
  assert.equal(t.includes('C:/'), false);
  assert.equal(t.includes('D:/'), false);
});

test('printPlan: an unsafe Windows config with spaces names the reason and the file', () => {
  const f = fakeIo();
  printPlan({
    agents: [],
    wrapped: [{ name: 'Éditeur Exemple', file: HOME + '\\Mes Documents\\mcp.json', servers: 3, backup: null, unsafe: 'a link to another place' }],
    launchers: [], shadowed: [],
    vault: { exists: false, home: HOME + '\\.zn', lines: [] },
  }, f.io);
  assert.deepEqual(f.lines(), [
    ...HEADER,
    'Will be removed:',
    '  MCP servers wrapped by zn-gate init --wrap-mcp',
    '    - Éditeur Exemple (3 wrapped): ' + HOME + '\\Mes Documents\\mcp.json cannot be restored safely (a link to another place), so it is left as it is: remove the "zn-gate shield" wrapping by hand',
    '',
  ]);
});

test('printPlan: only shadowed .env files under a Windows path with spaces print just the Left alone section', () => {
  const f = fakeIo();
  printPlan({ agents: [], wrapped: [], launchers: [], shadowed: [PROJECT + '\\.env.production'], vault: { exists: false, home: HOME + '\\.zn', lines: [] } }, f.io);
  assert.deepEqual(f.lines(), [
    ...HEADER,
    'Left alone:',
    '  - ' + PROJECT + '\\.env.production holds zn markers instead of values. The values are in the vault; run `zn env unshadow` first if you want them back in the file.',
    '',
  ]);
});

test('plan: a project folder whose name has spaces, accents and a long user name lists its marked .env file', async (t) => {
  const base = tempDir(t, 'zn-uninst-wide-');
  const home = path.join(base, 'Zoë Ñúñez ' + 'y'.repeat(60));
  const cwd = path.join(base, 'Mis Proyectos', 'Café Été');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, '.env'), 'EXAMPLE_TOKEN=__ZN_EXAMPLE_TOKEN__\n');
  fs.writeFileSync(path.join(cwd, '.env.example'), 'EXAMPLE_TOKEN=fake-value\n');
  const env = { HOME: home, USERPROFILE: home, PATH: '' };
  const p = await uninstall.plan({ home, env, cwd, envList: [] });
  assert.deepEqual(p.agents, []);
  assert.deepEqual(p.wrapped, []);
  assert.equal(p.vault.exists, false);
  assert.deepEqual(p.shadowed.map((s) => s.normalize('NFC')), [path.join(cwd, '.env').normalize('NFC')]);
  const f = fakeIo();
  printPlan(p, f.io);
  assert.deepEqual(f.lines().map((l) => l.normalize('NFC')), [
    ...HEADER,
    'Left alone:',
    ('  - ' + path.join(cwd, '.env') + ' holds zn markers instead of values. The values are in the vault; run `zn env unshadow` first if you want them back in the file.').normalize('NFC'),
    '',
  ]);
});
