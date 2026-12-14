'use strict';
/*
 * Edge cases of the Gemini CLI adapter: respond (empty and partial decisions, precedence between a deny, an
 * unreadable call, a rewrite proposal and a question), install (empty, invalid and oddly shaped settings files,
 * groups that mix zn with other hooks) and systemSettingsFile. Only fake values and temporary folders are used.
 */
process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const gemini = require('../lib/agents/gemini');

const FAKE_COMMAND = 'zn hook gemini';
const preTool = (extra = {}) => ({ event: 'pre_tool', tool: 'bash', input: { command: 'ls', texts: [] }, ...extra });

/* ------------------------------ respond ------------------------------ */

test('respond: no decision, an empty decision or one without an event gives no opinion', () => {
  assert.equal(gemini.respond(undefined), null);
  assert.equal(gemini.respond(null), null);
  assert.equal(gemini.respond({}), null);
  assert.equal(gemini.respond({ decision: 'deny', message: 'x' }), null);
  assert.equal(gemini.respond({ decision: 'deny', event: null }), null);
});

test('respond: an event other than pre_tool gives no opinion, even for a deny', () => {
  assert.equal(gemini.respond({ decision: 'deny', message: 'x', event: { event: null } }), null);
  assert.equal(gemini.respond({ decision: 'deny', message: 'x', event: { event: 'post_tool' } }), null);
  assert.equal(gemini.respond({ decision: 'ask', event: { event: '' } }), null);
});

test('respond: a deny without a message uses the default reason', () => {
  assert.deepEqual(gemini.respond({ decision: 'deny', event: preTool() }), { decision: 'deny', reason: 'Blocked by zn' });
  assert.deepEqual(gemini.respond({ decision: 'deny', message: '', event: preTool() }), { decision: 'deny', reason: 'Blocked by zn' });
});

test('respond: a deny keeps its own message, ahead of an unreadable call', () => {
  const d = { decision: 'deny', message: 'zn: example reason', event: preTool({ unreadable: 'zn: could not read it' }) };
  assert.deepEqual(gemini.respond(d), { decision: 'deny', reason: 'zn: example reason' });
});

test('respond: an unreadable call is denied with its reason whatever the decision', () => {
  const ev = preTool({ unreadable: 'zn: could not read the command of this call' });
  for (const decision of ['allow', undefined, 'ask']) {
    assert.deepEqual(gemini.respond({ decision, event: ev }), { decision: 'deny', reason: ev.unreadable });
  }
});

test('respond: a plain allow gives no opinion (zn never says allow)', () => {
  assert.equal(gemini.respond({ decision: 'allow', event: preTool() }), null);
  assert.equal(gemini.respond({ event: preTool() }), null);
});

test('respond: a wrap proposal becomes a deny that names the zn run command', () => {
  const ev = preTool({ input: { command: 'deploy --token $EXAMPLE_TOKEN', texts: [] } });
  const out = gemini.respond({ decision: 'ask', updatedInput: { command: 'zn run -- x' }, kind: 'wrap', event: ev });
  assert.equal(out.decision, 'deny');
  assert.ok(out.reason.includes('zn run -- deploy --token $EXAMPLE_TOKEN'), out.reason);
});

test('respond: a rewrite proposal that is not a wrap stays silent', () => {
  assert.equal(gemini.respond({ decision: 'ask', updatedInput: { command: 'ls' }, event: preTool() }), null);
  assert.equal(gemini.respond({ decision: 'ask', updatedInput: { command: 'ls' }, kind: 'other', event: preTool() }), null);
  // A wrap kind without a rewritten input is a plain question, so it is a deny.
  assert.equal(gemini.respond({ decision: 'ask', kind: 'wrap', event: preTool() }).decision, 'deny');
});

test('respond: a plain question becomes a deny that says Gemini CLI cannot ask', () => {
  const out = gemini.respond({ decision: 'ask', message: 'zn: example question.', event: preTool() });
  assert.equal(out.decision, 'deny');
  assert.ok(out.reason.startsWith('zn: example question. Gemini CLI cannot show that question'), out.reason);
  assert.ok(!/narrower path/.test(out.reason));
});

test('respond: a question without a message uses the default confirmation text', () => {
  const out = gemini.respond({ decision: 'ask', event: preTool() });
  assert.ok(out.reason.startsWith('zn needs your confirmation for this action.'), out.reason);
});

test('respond: a question about a search adds the narrower path hint', () => {
  const out = gemini.respond({ decision: 'ask', message: 'zn: q.', event: preTool({ tool: 'grep' }) });
  assert.equal(out.decision, 'deny');
  assert.ok(out.reason.endsWith(' For a search, naming a narrower path avoids the question.'), out.reason);
});

test('respond: a soft question stays silent unless it carries confirm', () => {
  assert.equal(gemini.respond({ decision: 'ask', soft: true, event: preTool() }), null);
  assert.equal(gemini.respond({ decision: 'ask', soft: true, confirm: true, event: preTool() }).decision, 'deny');
  assert.equal(gemini.respond({ decision: 'ask', updatedInput: { command: 'ls' }, confirm: true, event: preTool() }).decision, 'deny');
});

/* ------------------------------ install ------------------------------ */

function settingsIn(home) {
  return path.join(home, '.gemini', 'settings.json');
}

function writeSettings(home, text) {
  const file = settingsIn(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

test('install: a home without settings gets a new file, no backup and one zn group', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  const r = gemini.install({ home, command: FAKE_COMMAND });
  assert.equal(r.settings, settingsIn(home));
  assert.equal(r.backup, null);
  assert.ok(!r.warnings.some((w) => /do not commit it/.test(w)));
  const data = JSON.parse(fs.readFileSync(r.settings, 'utf8'));
  assert.deepEqual(data, {
    hooks: { BeforeTool: [{ matcher: '*', hooks: [{ name: 'zn-gate', type: 'command', command: FAKE_COMMAND, timeout: 15000 }] }] },
  });
});

test('install: an empty, whitespace-only or BOM-only settings file is treated as empty and backed up', (t) => {
  for (const text of ['', '   \n', '\uFEFF']) {
    const home = tempDir(t, 'zn-gemini-edge-');
    const file = writeSettings(home, text);
    const r = gemini.install({ home, command: FAKE_COMMAND });
    assert.ok(r.backup && fs.existsSync(r.backup), JSON.stringify(text));
    assert.equal(fs.readFileSync(r.backup, 'utf8'), text);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.BeforeTool.length, 1);
  }
});

test('install: settings that are not valid JSON are refused and left unchanged', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  const file = writeSettings(home, '{ "hooks": ');
  assert.throws(() => gemini.install({ home, command: FAKE_COMMAND }), Error);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "hooks": ');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json']);
});

test('install: settings that hold an array, null or a number are refused and left unchanged', (t) => {
  for (const [text, what] of [['[]', 'an array'], ['null', 'null'], ['7', 'number']]) {
    const home = tempDir(t, 'zn-gemini-edge-');
    const file = writeSettings(home, text);
    assert.throws(() => gemini.install({ home, command: FAKE_COMMAND }), { message: file + ' must hold a JSON object, not ' + what + ' (left unchanged)' });
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('install: a hooks field that is a list or a string is refused', (t) => {
  for (const [hooks, what] of [[[], 'an array'], ['x', 'string']]) {
    const home = tempDir(t, 'zn-gemini-edge-');
    const file = writeSettings(home, JSON.stringify({ hooks }));
    assert.throws(() => gemini.install({ home, command: FAKE_COMMAND }), { message: '"hooks" in ' + file + ' must be an object, not ' + what + ' (left unchanged)' });
  }
});

test('install: a hooks field that is null is replaced by a new hooks object', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  const file = writeSettings(home, JSON.stringify({ hooks: null, theme: 'example' }));
  gemini.install({ home, command: FAKE_COMMAND });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.theme, 'example');
  assert.equal(data.hooks.BeforeTool.length, 1);
});

test('install: a BeforeTool of null, a string or a number is refused', (t) => {
  for (const value of [null, 'x', 0]) {
    const home = tempDir(t, 'zn-gemini-edge-');
    const file = writeSettings(home, JSON.stringify({ hooks: { BeforeTool: value } }));
    assert.throws(() => gemini.install({ home, command: FAKE_COMMAND }), { message: '"hooks.BeforeTool" in ' + file + ' must be a list (left unchanged)' });
  }
});

test('install: an empty BeforeTool list gets one zn group', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  const file = writeSettings(home, JSON.stringify({ hooks: { BeforeTool: [] } }));
  gemini.install({ home, command: FAKE_COMMAND });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.BeforeTool.length, 1);
});

test('install: odd entries in BeforeTool are kept, a bare zn entry and groups left with no hook are dropped', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  const other = { name: 'other', type: 'command', command: '/opt/example/check.sh' };
  const file = writeSettings(home, JSON.stringify({
    hooks: {
      BeforeTool: [
        'not-a-group',
        null,
        { matcher: 'read_file', hooks: [other, { type: 'command', command: FAKE_COMMAND }] },
        { matcher: '*', hooks: [{ type: 'command', command: FAKE_COMMAND }] },
        { command: FAKE_COMMAND },
        { matcher: 'x', hooks: [] },
      ],
      AfterTool: [{ matcher: '*', hooks: [other] }],
    },
  }));
  gemini.install({ home, command: FAKE_COMMAND });
  const hooks = JSON.parse(fs.readFileSync(file, 'utf8')).hooks;
  assert.deepEqual(hooks.BeforeTool, [
    'not-a-group',
    null,
    { matcher: 'read_file', hooks: [other] },
    { matcher: '*', hooks: [{ name: 'zn-gate', type: 'command', command: FAKE_COMMAND, timeout: 15000 }] },
  ]);
  assert.deepEqual(hooks.AfterTool, [{ matcher: '*', hooks: [other] }]);
});

test('install: running it twice leaves one zn group and makes two different backups', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  const file = writeSettings(home, '{}');
  const first = gemini.install({ home, command: FAKE_COMMAND });
  const second = gemini.install({ home, command: FAKE_COMMAND });
  assert.ok(first.backup && second.backup);
  assert.notEqual(first.backup, second.backup);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.BeforeTool.length, 1);
});

test('install: user scope gives four warnings, project scope adds the trust note', (t) => {
  const home = tempDir(t, 'zn-gemini-edge-');
  assert.equal(gemini.install({ home, command: FAKE_COMMAND }).warnings.length, 4);
  const project = tempDir(t, 'zn-gemini-project-');
  const r = gemini.install({ scope: 'project', projectDir: project, command: FAKE_COMMAND });
  assert.equal(r.settings, path.join(project, '.gemini', 'settings.json'));
  assert.equal(r.warnings.length, 5);
  assert.ok(r.warnings.some((w) => /untrusted until the user approves it/.test(w)));
});

/* ------------------------- systemSettingsFile ------------------------ */

test('systemSettingsFile: an absolute path outside any home, the same on every call and for any argument', () => {
  const p = gemini.systemSettingsFile();
  assert.ok(path.posix.isAbsolute(p));
  assert.equal(path.posix.basename(p), 'settings.json');
  for (const arg of [undefined, null, '', 0, {}, { scope: 'user', home: '/home/example' }, 'project']) {
    assert.equal(gemini.systemSettingsFile(arg), p);
  }
  assert.notEqual(p, gemini.settingsFile({ home: '/home/example' }));
});
