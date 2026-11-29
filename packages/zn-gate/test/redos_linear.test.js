'use strict';

// The linear replacements of lib/linear-text.js and their callers: same result
// as the regex each one replaced (random inputs built from the characters that
// matter), and fast on the inputs that made those regexes backtrack.

const test = require('node:test');
const assert = require('node:assert/strict');
const { trimTrailing, stripInlineComment } = require('../lib/linear-text');
const codex = require('../lib/agents/codex');
const opencode = require('../lib/agents/opencode');
const { parseDotenv } = require('../lib/scrub/exact');
const exact = require('../lib/linear-text');
const { normalizeProject } = require('../lib/vault/store');
const { claudePermission } = require('../lib/audit/patterns');
const { _internal: audit } = require('../lib/audit');
const { budget } = require('./helpers/time_budget');

const BIG = 200 * 1024;

function ms(fn) {
  const t0 = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t0) / 1e6;
}

// Deterministic pseudo-random strings from a list of pieces.
function* randomStrings(pieces, count, maxPieces, seed = 7) {
  let x = seed;
  const next = () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x;
  };
  for (let n = 0; n < count; n++) {
    let s = '';
    const len = next() % (maxPieces + 1);
    for (let i = 0; i < len; i++) s += pieces[next() % pieces.length];
    yield s;
  }
}

function oldPatchFiles(patch) {
  const files = [];
  const re = /^\s*\*\*\* (?:Add|Update|Delete) File: (.+)$|^\s*\*\*\* Move to: (.+)$/gm;
  let m;
  while ((m = re.exec(String(patch || ''))) !== null) files.push((m[1] || m[2]).trim());
  return files;
}

test('patchFiles sees at least every file the old regex saw', () => {
  const pieces = ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ', '*** Add File:', '** Add File: ',
    ' ', '\t', '\n', '\r\n', 'a', 'b.js', ' x ', '*', '#', ' '];
  for (const s of randomStrings(pieces, 20000, 12)) {
    const now = new Set(codex.patchFiles(s));
    for (const f of oldPatchFiles(s).filter(Boolean)) assert.ok(now.has(f), JSON.stringify([s, f]));
  }
});

test('patchScan sees every marker Codex reads and flags marker-like lines it cannot read', () => {
  const decoy = '*** Begin Patch\n*** Add File: ok.txt\n+x\n';
  const scan = (s) => codex.patchScan(decoy + s + '\n*** End Patch');
  assert.deepEqual(scan('\u0085*** Update File: ~/.zn/x').files, ['ok.txt', '~/.zn/x'], 'NEL before a marker');
  const nel = scan('*** Update File: ~/.zn/x\u0085');
  assert.ok(nel.files.includes('~/.zn/x'), 'NEL after the path: the name Codex uses');
  assert.equal(nel.suspicious, true, 'NEL after the path: a name with U+0085 is refused');
  for (const s of ['*** Update File:~/.zn/x', '*** update file: ~/.zn/x', '***Update File: x', '*** Rename File: x',
    '*** Environment ID: other', '*** Add File: ', '*** Move to:x']) {
    assert.equal(scan(s).suspicious, true, JSON.stringify(s));
  }
  // Codex keeps the spaces after the marker in the name: " /../.zn/x" is cwd/.zn/x.
  assert.ok(scan('*** Add File:  /../.zn/x').files.includes(' /../.zn/x'));
  // Codex and OpenCode split lines only at '\n': a '\r' or U+2028 inside a name is refused.
  for (const s of ['*** Add File: a\r/../.zn/x', '*** Add File: a\u2028/../.zn/x', '*** Add File: a\u2029/x', '*** Add File: a\tb']) {
    assert.equal(scan(s).suspicious, true, JSON.stringify(s));
  }
  assert.deepEqual(codex.patchFiles('*** Add File: a.txt\r\n+x\r\n'), ['a.txt'], 'CRLF patches still read');
  for (const s of ['+*** Add File: x', ' context *** Add File: x', '@@ def f():', '-*** Update File: y', ' *** Update notes below',
    '*** Additional notes', '*** Move to the next section', '***Update file names***', '*** Rename step']) {
    assert.equal(scan(s).suspicious, false, JSON.stringify(s));
  }
  const ev = codex.normalize({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', cwd: '/w',
    tool_input: { command: decoy + '*** Environment ID: other\n*** End Patch' } });
  assert.equal(ev.input.unparsed, true);
  const oc = opencode.normalize({ hook: 'tool.execute.before', tool: 'apply_patch', cwd: '/w',
    args: { patchText: decoy + '*** update file: x\n*** End Patch' } });
  assert.equal(oc.input.unparsed, true);
});

test('stripInlineComment gives the same value as the old regex, and .env values use it', () => {
  const pieces = [' ', '\t', '#', 'a', 'b', '\n', '\r', '\u2028', '##', ' #', '"', "'"];
  for (const s of randomStrings(pieces, 20000, 12)) {
    assert.equal(stripInlineComment(s), s.replace(/\s+#.*$/, ''), JSON.stringify(s));
  }
  assert.deepEqual(parseDotenv('A=abc  # comment\nB="a # b"\nC=a#b'), [['A', 'abc'], ['B', 'a # b'], ['C', 'a#b']]);
});

test('the .npmrc and .znrules readers give the same result as the old regexes', () => {
  const oldNpm = /(?:^|:)(_authToken|_auth|_password)\s*=\s*(\S+)\s*$/;
  const npmPieces = ['_authToken', '_auth', '_password', '_authT', ':', '=', ' ', '\t', '\v', '\u00a0', '\ufeff', '\u0085', '\r', 'a', 'b', '${X}', '//r/'];
  for (const s of randomStrings(npmPieces, 30000, 10)) {
    const line = s.trim();
    const m = oldNpm.exec(line);
    assert.deepEqual(exact.npmAuth(line), m ? [m[1], m[2]] : null, JSON.stringify(line));
  }
  const oldZn = /^\s*secret:\s*(.+?)\s*$/;
  const znPieces = ['secret:', 'secret', ':', ' ', '\t', '\r', '\u2028', '\u00a0', '\ufeff', '\u0085', 'A=', 'x', 'B_C=v', '#'];
  for (const s of randomStrings(znPieces, 30000, 10)) {
    const m = oldZn.exec(s);
    assert.equal(exact.znrulesValue(s), m ? m[1] : null, JSON.stringify(s));
  }
});

test('trimTrailing, the audit helpers and normalizeProject match the old regexes', () => {
  for (const s of randomStrings(['=', 'a', ' ', '*', '/', '\\', 'x='], 5000, 10)) {
    assert.equal(trimTrailing(s, '='), s.replace(/=+$/, ''));
    assert.equal(trimTrailing(s, '*'), s.replace(/\*+$/, ''));
    assert.equal(trimTrailing(s, '\\/'), s.replace(/[\\/]+$/, ''));
    const t = s.trim();
    assert.equal(audit.withoutTrailingEquals(t), t.replace(/\s*=$/, ''), JSON.stringify(t));
  }
  const old = /^\s*(?:contents|pull-requests|issues|actions|packages|id-token|deployments|statuses|checks)\s*:\s*write\b/m;
  const pieces = ['contents', 'issues', 'checks', 'checksum', 'id-token', 'pull-requests', ':', ' ', '\t', '\n', '\r', 'write', 'writer',
    'read', 'x', '#', '\u2029'];
  for (const s of randomStrings(pieces, 20000, 10)) assert.equal(audit.grantsWrite(s), old.test(s), JSON.stringify(s));
});

test('the inputs that made those regexes backtrack now take milliseconds', () => {
  const nl = '\n'.repeat(BIG);
  const cases = {
    'patchFiles on newlines': () => codex.patchFiles(nl + '*** Add File: x'),
    '.env value on spaces': () => parseDotenv('A=a' + ' '.repeat(BIG) + 'b'),
    '.env value on spaces then #': () => parseDotenv('A=a' + ' '.repeat(BIG) + '#'),
    'grantsWrite on newlines': () => audit.grantsWrite('contents' + nl + 'x'),
    'grantsWrite on spaces': () => audit.grantsWrite(('checks' + ' '.repeat(50)).repeat(BIG / 60)),
    'withoutTrailingEquals on spaces': () => audit.withoutTrailingEquals('[' + ' '.repeat(BIG) + 'x'),
    'claudePermission on stars': () => claudePermission('Bash(' + '*'.repeat(BIG) + 'x)'),
    'normalizeProject on slashes': () => normalizeProject('/' + '\\'.repeat(BIG) + 'x'),
    'trimTrailing on equals': () => trimTrailing('='.repeat(BIG) + 'x', '='),
    '.npmrc line of auth keys': () => exact.npmAuth(':_auth='.repeat(BIG / 7) + ' x'),
    '.npmrc line of spaces': () => exact.npmAuth('_auth=' + ' '.repeat(BIG) + 'x y'),
    '.znrules line of spaces': () => exact.znrulesValue('secret: a' + ' '.repeat(BIG) + 'b'),
    '.znrules line of spaces only': () => exact.znrulesValue('secret:' + ' '.repeat(BIG)),
  };
  for (const [name, fn] of Object.entries(cases)) {
    const t = Math.min(ms(fn), ms(fn));
    assert.ok(t < 200, `${name} took ${t.toFixed(1)} ms`);
  }
});

test('Codex and OpenCode refuse a patch over 100 KB before parsing it', () => {
  const big = '*** Begin Patch\n*** Add File: a.txt\n+' + 'x'.repeat(codex.PATCH_SCAN_CAP) + '\n*** End Patch';
  const ev = codex.normalize({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: big }, cwd: '/w' });
  assert.equal(ev.input.tooLong, true);
  assert.equal(ev.input.unparsed, false);
  const oc = opencode.normalize({ hook: 'tool.execute.before', tool: 'apply_patch', args: { patchText: big }, cwd: '/w' });
  assert.equal(oc.input.tooLong, true);
  const small = codex.normalize({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: '*** Add File: a.txt\n+x' }, cwd: '/w' });
  assert.equal(small.input.tooLong, false);
  assert.deepEqual(small.input.paths, ['a.txt']);
});

test('the OpenCode hook denies a patch over 100 KB too', async () => {
  const runner = require('../lib/hooks/runner');
  const big = '*** Begin Patch\n' + '\n'.repeat(codex.PATCH_SCAN_CAP) + '*** Add File: a.txt\n+x\n*** End Patch';
  const raw = { hook: 'tool.execute.before', tool: 'apply_patch', args: { patchText: big }, cwd: process.cwd() };
  const { decision } = await runner.handle(opencode, raw, {});
  assert.equal(decision.decision, 'deny');
  assert.match(decision.message, /too long for zn to check/);
});

test('the Codex hook denies a patch over 100 KB with a clear message', async () => {
  const runner = require('../lib/hooks/runner');
  const big = '*** Begin Patch\n' + '\n'.repeat(codex.PATCH_SCAN_CAP) + '*** Add File: a.txt\n+x\n*** End Patch';
  const raw = { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: big }, cwd: process.cwd() };
  const t0 = Date.now();
  const { decision } = await runner.handle(codex, raw, {});
  assert.equal(decision.decision, 'deny');
  assert.match(decision.message, /too long for zn to check/);
  assert.ok(Date.now() - t0 < budget(2000));
});

const { assertLinear } = require('./helpers/time_ratio');

// ---- Worst-case sweep (every regex measured on long repetitive input): the fixes it led to ----

const linearText = require('../lib/linear-text');

test('the quote, bracket and escape trimmers match the regexes they replaced', () => {
  const pieces = ['"', "'", '`', '(', ')', '$(', '$', ' ', 'a', '[', ']', '\\', 'n', 'r', 't', '\n', '/', '.', ' '];
  for (const s of randomStrings(pieces, 20000, 12)) {
    assert.equal(linearText.trimBoth(s, '"\''), s.replace(/^["']+|["']+$/g, ''), JSON.stringify(s));
    assert.equal(linearText.trimBoth(s, '_'), s.replace(/^_+|_+$/g, ''), JSON.stringify(s));
    assert.equal(linearText.trimWordBrackets(s), s.replace(/^(?:\$\(|[("'\x60])+|["'\x60)]+$/g, ''), JSON.stringify(s));
    assert.equal(linearText.trimTrailingEscapes(s), s.replace(/(?:\\[nrt])+$/, ''), JSON.stringify(s));
    assert.equal(linearText.trimTrailingSpace(s, '.'), s.replace(/[.\s]+$/, ''), JSON.stringify(s));
    assert.equal(linearText.trimTrailingSpace(s), s.replace(/\s+$/, ''), JSON.stringify(s));
    assert.equal(s.trimEnd(), s.replace(/\s+$/, ''), JSON.stringify(s));
    assert.equal(linearText.replaceBrackets(s, 'x'), s.replace(/\[[^\]]*\]/g, 'x'), JSON.stringify(s));
    assert.equal(linearText.trimTrailing(s, '/'), s.replace(/\/+$/, ''), JSON.stringify(s));
    assert.equal(linearText.trimTrailing(s, '.,;:!?'), s.replace(/[.,;:!?]+$/, ''), JSON.stringify(s));
    assert.equal(linearText.trimTrailing(s, '\n'), s.replace(/\n+$/, ''), JSON.stringify(s));
  }
});

test('the stderr-redirect rewrite and the Windows argument quoting match the regexes they replaced', () => {
  const { cmdQuote } = require('../lib/broker/run');
  const pieces = ['<', '>', '&', '0', '1', '2', '-', ' ', 'a', '"', '\\', '>>'];
  for (const s of randomStrings(pieces, 20000, 12)) {
    assert.equal(s.replace(/([<>])&(\d+|-)/g, '$1_$2'), s.replace(/(\d*[<>]+)&(\d+|-)/g, '$1_$2'), JSON.stringify(s));
    const old = '"' + s.replace(/(\\*)"/g, '$1$1""').replace(/(\\*)$/, '$1$1') + '"';
    assert.equal(cmdQuote(s), old, JSON.stringify(s));
  }
});

test('the registry readers see the same lines as before with the line-start whitespace narrowed', () => {
  const neu = /^[^\S\n\r\u2028\u2029]*(?:@[\w.-]+:)?registry\s*=\s*["']?([^\s"']+)/gim;
  const old = /^\s*(?:@[\w.-]+:)?registry\s*=\s*["']?([^\s"']+)/gim;
  const pieces = ['registry', '@s:', '=', ' ', '\t', '\n', '\r', '\u2028', ' ', 'https://x.example/', 'a', '"', '#'];
  for (const s of randomStrings(pieces, 20000, 12)) {
    assert.deepEqual([...s.matchAll(neu)].map((m) => m[1]), [...s.matchAll(old)].map((m) => m[1]), JSON.stringify(s));
  }
});

test('worst-case inputs: the trimmers, the redirect rewrite and the hook entry points stay linear', () => {
  const { cmdQuote } = require('../lib/broker/run');
  const destructive = require('../lib/destructive');
  const policy = require('../lib/hooks/policy');
  const cases = {
    'trimBoth on quotes': (n) => linearText.trimBoth('"'.repeat(n) + 'x', '"\''),
    'trimWordBrackets on quotes': (n) => linearText.trimWordBrackets('x' + '"'.repeat(n) + '!'),
    'trimTrailingSpace on spaces': (n) => linearText.trimTrailingSpace('x' + ' '.repeat(n) + 'y'),
    'trimTrailingEscapes on backslashes': (n) => linearText.trimTrailingEscapes('\\'.repeat(n) + 'x'),
    'replaceBrackets on opening brackets': (n) => linearText.replaceBrackets('['.repeat(n)),
    'cmdQuote on backslashes': (n) => cmdQuote('\\'.repeat(n) + 'x'),
    'checkCommand on zeros': (n) => destructive.checkCommand('0'.repeat(n)),
    'checkCommand on angle brackets': (n) => destructive.checkCommand('<'.repeat(n)),
    'bashDenial on zeros': (n) => policy.bashDenial('0'.repeat(n), {}),
    'bashDenial on quotes': (n) => policy.bashDenial('"'.repeat(n), {}),
    'bashDenial on slashes': (n) => policy.bashDenial('/'.repeat(n), {}),
    'bashDenial on backslashes': (n) => policy.bashDenial('\\'.repeat(n), {}),
  };
  for (const [label, fn] of Object.entries(cases)) assertLinear(fn, (k) => k, 90 * 1024, label);
});

test('a project .npmrc of blank lines is read in linear time', (t) => {
  const fs = require('fs');
  const path = require('path');
  const { tempDir } = require('./helpers/tmp');
  const { privateRegistry } = require('../lib/package-registry');
  const dir = tempDir(t, 'zn-npmrc-');
  const read = (text) => {
    fs.writeFileSync(path.join(dir, '.npmrc'), text);
    return privateRegistry('npm', { env: {}, cwd: dir, home: dir });
  };
  const blanks = (n) => '\n'.repeat(n);
  assertLinear((text) => read(text), (k) => blanks(k), 1024 * 1024, 'blank lines');
  assertLinear((text) => read(text), (k) => ' \n'.repeat(k / 2) + 'x', 1024 * 1024, 'space lines');
  assert.equal(read(blanks(1000) + '  registry=https://registry.example.invalid/\n'), true, 'a private registry after blank lines is still found');
  assert.equal(read(blanks(1000) + 'save-exact=true\n'), false);
});
