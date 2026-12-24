'use strict';
// Text serialised as JSON (the evidence preview of a tool call's arguments): a secret that starts a line or
// follows a tab is preceded by the two characters of the escape, so it must still be redacted. Fake values
// only. The Python package reads the same fixture (tests/test_redact_json_escape.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactSecrets } = require('../lib/rules');
const evidence = require('../lib/evidence');

const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'redact_json_escape_cases.json'), 'utf8'));

for (const c of FIX.cases) {
  test(`redactSecrets masks it: ${c.name}`, () => {
    const out = redactSecrets(c.input).sanitized;
    assert.ok(!out.includes(c.secret), out);
    assert.ok(out.includes(c.keep), out);
    assert.ok(out.includes('[REDACTED_'), out);
  });
}

for (const c of FIX.negatives) {
  test(`redactSecrets leaves it alone: ${c.name}`, () => {
    assert.equal(redactSecrets(c.input).sanitized, c.input);
  });
}

function previewsOf(payloads) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-json-'));
  try {
    const file = path.join(dir, 'evidence.jsonl');
    return payloads.map((payload) => evidence.logEvidence(
      { agent: 'test', phase: 'tool-call', tool_name: 'x', payload, verdict: 'allow' }, file, { lockWaitMs: 500, noStats: true },
    ).payload_preview);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the evidence preview of an object payload and of its JSON text hides a secret at the start of a line', () => {
  const key = 'AKIAIOSFODNN7EXAMPLE';
  const obj = { text: 'line one\n' + key, nested: { list: ['x\n' + key] } };
  for (const preview of previewsOf([obj, JSON.stringify(obj), { a: 'b\n' + key }])) {
    assert.ok(!preview.includes(key), preview);
    assert.ok(preview.includes('[REDACTED_AWS_KEY]'), preview);
  }
});

test('the hash of the payload is still the hash of the unredacted JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-ev-json-'));
  try {
    const obj = { text: 'line one\nAKIAIOSFODNN7EXAMPLE' };
    const rec = evidence.logEvidence({ agent: 'test', phase: 'tool-call', tool_name: 'x', payload: obj, verdict: 'allow' },
      path.join(dir, 'evidence.jsonl'), { lockWaitMs: 500, noStats: true });
    const want = require('crypto').createHash('sha256').update(JSON.stringify(obj)).digest('hex');
    assert.equal(rec.payload_sha256, want);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a colored secret at the start of a line of JSON text is masked', () => {
  // The color code is inside or in front of the key, and the line break is written as an escape.
  const key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  for (const value of ['x\n\x1b[31m' + key + '\x1b[0m', 'x\n' + key.slice(0, 9) + '\x1b[1m' + key.slice(9), 'x\t' + key.slice(0, 9) + '\u200b' + key.slice(9)]) {
    const text = JSON.stringify({ text: value });
    for (const out of [redactSecrets(text).sanitized, ...previewsOf([{ text: value }, text])]) {
      assert.ok(!out.includes(key.slice(0, 9)) && !out.includes(key.slice(9)), out);
      assert.ok(out.includes('[REDACTED_'), out);
    }
  }
});

// The hook that masks the tool output an agent reads uses lib/scrub/engine, not redactSecrets: the same escapes
// must not hide a secret there either, in JSON text and in JSON text inside JSON text (each level doubles the
// backslashes).
const engine = require('../lib/scrub/engine');
const runner = require('../lib/hooks/runner');
const { createFakeVault } = require('./helpers/fake_vault');
const { assertLinear } = require('./helpers/time_ratio');
const { generateAll } = require('./fixtures/fake_secrets');

// An AWS secret access key has no format of its own (40 letters and digits): only the name next to it gives it away.
const KINDS = generateAll(20261222, { perType: 2 }).secrets.map(
  (s) => (s.type === 'aws_secret_access_key' ? { ...s, value: 'aws_secret_access_key=' + s.value } : s));
const BREAKS = ['\\n', '\\r\\n', '\\t', '\\u000a', '\\u000D\\u000A'];
const inner = (s) => JSON.stringify(s).slice(1, -1);

// The value after (and before) each spelling of a break, in one to three levels of JSON text: [head, value as it is written, tail].
function jsonTexts(value) {
  const out = [];
  for (const esc of BREAKS) {
    let parts = ['{"log":"first line' + esc, inner(value), esc + 'last line","n":1}'];
    for (let depth = 1; depth <= 3; depth++) {
      out.push({ esc, depth, parts });
      parts = ['{"body":"' + inner(parts[0]), inner(parts[1]), inner(parts[2]) + '"}'];
    }
  }
  return out;
}

// The parts of a value that must not be readable: each long line of it (a private key has many).
const pieces = (s) => (s.value.includes('\n') ? s.value.split('\n').filter((l) => l.length > 30 && !l.startsWith('-----')) : [s.sensitive]);

const vaultCtx = (vault, destination = 'assistant') => ({ project: '/work/app', agent: 'test', tool: 'bash', destination, vault });

test('engine: every kind of secret after an escaped break in JSON text is masked, the text around it is kept and it can be restored', async () => {
  for (const s of KINDS) {
    const vault = createFakeVault();
    for (const { esc, depth, parts } of jsonTexts(s.value)) {
      const text = parts.join('');
      const where = `${s.type} after ${esc}, ${depth} level(s)`;
      const { text: out } = await engine.tokenize(text, vaultCtx(vault));
      for (const piece of pieces(s)) assert.ok(!out.includes(piece), where + ': ' + out);
      assert.ok(out.startsWith(parts[0]) && out.endsWith(parts[2]), where + ' changed the text around it: ' + out);
      let v = JSON.parse(out);
      for (let i = 1; i < depth; i++) v = JSON.parse(v.body);
      const [first, last] = [JSON.parse('"first line' + esc + '"'), JSON.parse('"' + esc + 'last line"')];
      assert.ok(v.log.startsWith(first) && v.log.endsWith(last) && v.n === 1, where + ': ' + out);
      const back = await engine.detokenize(out, vaultCtx(vault, 'write_ignored'));
      assert.equal(back.text, text, where);
    }
  }
});

test('hook: the tool output an agent reads has no secret after an escaped break, in JSON text of one or two levels', async () => {
  const deps = { engine: () => engine, vault: async () => null };
  for (const s of KINDS) {
    const texts = jsonTexts(s.value).filter((t) => t.depth < 3).map((t) => t.parts.join(''));
    const output = { content: texts.map((text) => ({ type: 'text', text })) };
    const res = await runner.decidePost({ event: 'post_tool', tool: 'mcp', toolName: 'mcp__srv__tool', input: {}, output, cwd: process.cwd(), sessionId: 's1' }, deps, 'claude-code');
    assert.equal(res.decision, 'allow', s.type);
    assert.equal(res.updatedOutput.content.length, texts.length, s.type);
    for (const { text } of res.updatedOutput.content) {
      for (const piece of pieces(s)) assert.ok(!text.includes(piece), s.type + ': ' + text);
      assert.doesNotThrow(() => JSON.parse(text), s.type + ': ' + text);
    }
  }
});

test('engine: a break in front of the letters of a word is not a secret, in plain text or in JSON text', () => {
  const assigned = 'const read = () => {\n  write(".env", "API_TOKEN=\\n");\n  check("API_KEY=\\n" + value);\n};';
  for (const plain of [
    'C:\\new\\notes.txt', 'open C:\\temp\\build\\readme.md, then C:\\users\\test\\file.bin', 'first line\nsecond line of the note\tand a tab',
    'API_TOKEN=\nexport the token by hand', 'the password:\nis asked for on the next screen', 'caf\u00e9 1234\n\u00e9t\u00e9 5678', assigned,
  ]) {
    for (let text = plain, depth = 0; depth <= 3; text = JSON.stringify({ body: text }), depth++) {
      assert.deepEqual(engine.scan(text, { exact: false }), [], `${depth}: ${text}`);
    }
  }
});

test('engine: a longer value that the direct reading finds is kept whole, and a value stored in the vault too', async () => {
  const vault = createFakeVault();
  const stored = 'nightly-' + 'q7w8e9r0t1y2';
  const ctx = { ...vaultCtx(vault), exactValues: [{ name: 'NIGHTLY', type: 'SECRET', value: stored }] };
  // The stored value starts with a letter that an escape could end with: "\nightly-..." is a backslash and the value.
  for (const text of [JSON.stringify({ log: 'x\n' + stored + '\ny' }), '{"log":"x\\' + stored + '"}']) {
    const spans = engine.scan(text, ctx).filter((s) => s.source === 'exact');
    assert.deepEqual(spans.map((s) => text.slice(s.start, s.end)), [stored], text);
  }
  const key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const wide = JSON.stringify({ log: 'DB_PASSWORD="' + 'I2Gm x3Y7W ' + key + '"' });
  const [span] = engine.scan(wide, { exact: false });
  assert.ok(wide.slice(span.start, span.end).includes('I2Gm x3Y7W ' + key), wide);
});

test('the time to read the escapes of JSON text grows with its length', () => {
  const key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const line = 'the build wrote the report to C:\\out\\notes.txt';
  for (const [label, unit] of [['log lines', line + '\n'], ['log lines with a key', line + '\n' + key + '\n']]) {
    assertLinear((t) => engine.scan(t, { exact: false }), (k) => JSON.stringify({ log: unit.repeat(k) }), 4000, label);
  }
  for (const [label, unit] of [['backslashes', '\\'], ['escapes', '\\n'], ['escapes and letters', '\\nx'], ['escapes with four backslashes', '\\\\\\\\n'], ['an escape after an escape', '\\u000a\\t1']]) {
    assertLinear((t) => engine.scan(t, { exact: false }), (k) => unit.repeat(k), 60000, label);
  }
});

test('redactSecrets masks what it masks without the reading of the escapes, and more', () => {
  // The rules run in order: a key found only after an escape must not take a longer value out of their reach.
  const key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  for (const sep of ['\n', '\t', '\r\n']) {
    for (const value of ['DB_PASSWORD=I2Gm' + sep + '3Y7WkQ9' + sep + key, 'DB_PASSWORD=I2Gm9xQ2' + sep + key + sep + 'end']) {
      const text = JSON.stringify({ log: value });
      const out = redactSecrets(text).sanitized;
      for (const piece of ['I2Gm', key, key.slice(4)]) assert.ok(!out.includes(piece), out);
    }
  }
});

test('the preview of a member whose name says that it is a secret hides the whole value', () => {
  // The value is a line that a rule of its own would mask only in part.
  const token = 'rkuoMrMRMEymX3DeGW4AEaGRWLk2q6qm';
  for (const value of ['Authorization: Bearer ' + token, 'api_key: ' + token.slice(0, 20) + ' v1.2.3', '\x1b[1;32mapi_key: ' + token.slice(0, 20) + ' ']) {
    assert.deepEqual(previewsOf([{ password: value }, { note: 'x', password: value }]),
      ['{"password":"[REDACTED_SECRET]"}', '{"note":"x","password":"[REDACTED_SECRET]"}'], value);
  }
});

test('a value that only one of the readings finds is masked in a text with terminal and JSON escapes', () => {
  const { redactScanSecrets } = require('../lib/rules');
  const token = 'xKnZGDDvFIZKh';
  const key = 'sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
  const aws = 'AKIAVAXSNIN';
  // Without its terminal escapes the first text turns into another JSON escape, the second glues a letter to the key,
  // and in the third the reading of the terminal escapes turns the quoted value down.
  for (const [text, gone] of [
    ['{"text":"mail\\tapi_key: ' + token + '\\\\u001bnuyLRwc"}', [token, 'nuyLRwc']],
    ['{"text":"\\u001b4242\\tx\u009b\\n' + key + ',"}', [key]],
  ]) {
    const out = redactSecrets(text).sanitized;
    for (const piece of gone) assert.ok(!out.includes(piece), out);
    assert.doesNotThrow(() => JSON.parse(out), out);
  }
  const quoted = '"password": "' + aws + '\\u001b[QJHHGWPUG\\"pf8do6 and SL5NSW7BEW|"';
  assert.ok(!redactScanSecrets(quoted).sanitized.includes(aws), redactScanSecrets(quoted).sanitized);
});
