'use strict';

// The JSON Schemas shipped in schemas/ describe the project rules file (zn.config.json) and the
// organization policy. They are written by hand, so this test keeps them from drifting away from the code
// that really reads those files: the same keys, the same limits, the same verdict on a set of inputs, and
// every example in the docs valid.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rules = require('../lib/rules');
const policy = require('../lib/team/policy');
const linearRegex = require('../lib/linear-regex');

const root = path.resolve(__dirname, '..');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(root, 'schemas', f), 'utf8'));
const configSchema = readJson('zn.config.schema.json');
const policySchema = readJson('org-policy.schema.json');

/* A small validator for the parts of JSON Schema these two files use. An unknown keyword throws, so a new
 * keyword in a schema cannot be silently skipped by this test. */
const KNOWN = new Set(['$schema', '$id', '$ref', '$defs', 'title', 'description', 'type', 'properties', 'required',
  'additionalProperties', 'items', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'minimum',
  'pattern', 'enum', 'const', 'not']);

function validate(schema, value, top, at = '') {
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`validator does not know "${k}"`);
  if (schema.$ref) {
    const name = schema.$ref.replace('#/$defs/', '');
    const sub = top.$defs[name];
    if (!sub) throw new Error(`no definition ${schema.$ref}`);
    const e = validate(sub, value, top, at);
    if (e) return e;
  }
  const bad = (m) => `${at || '(root)'}: ${m}`;
  if (schema.type) {
    const t = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
    if (t !== schema.type) return bad(`expected ${schema.type}`);
  }
  if (schema.enum && !schema.enum.includes(value)) return bad('not in enum');
  if ('const' in schema && value !== schema.const) return bad('not the constant');
  if (typeof value === 'string') {
    const len = Array.from(value).length;
    if (schema.minLength !== undefined && len < schema.minLength) return bad('too short');
    if (schema.maxLength !== undefined && len > schema.maxLength) return bad('too long');
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return bad('pattern');
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) return bad('below minimum');
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return bad('too few items');
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return bad('too many items');
    if (schema.uniqueItems && new Set(value.map((x) => JSON.stringify(x))).size !== value.length) return bad('duplicate items');
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const e = validate(schema.items, value[i], top, `${at}[${i}]`);
        if (e) return e;
      }
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const r of schema.required || []) if (!(r in value)) return bad(`missing ${r}`);
    const props = schema.properties || {};
    for (const k of Object.keys(value)) {
      if (props[k]) {
        const e = validate(props[k], value[k], top, `${at}.${k}`);
        if (e) return e;
      } else if (schema.additionalProperties === false) return bad(`unknown key ${k}`);
    }
  }
  if (schema.not && !validate(schema.not, value, top, at)) return bad('matches a forbidden shape');
  return null;
}

const configValid = (doc) => validate(configSchema, doc, configSchema) === null;
const policyValid = (doc) => validate(policySchema, doc, policySchema) === null;

/* ---------------- the same keys ---------------- */

test('zn.config.json: the schema lists exactly the keys the loader reads', () => {
  const src = fs.readFileSync(path.join(root, 'lib', 'rules.js'), 'utf8');
  const named = /RULE_FILE_KEYS\s*=\s*\[([^\]]*)\]/.exec(src);
  let keys;
  if (named) keys = [...named[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  else {
    const body = src.slice(src.indexOf('function loadCustomConfig'), src.indexOf('function invalidRulesResult'));
    keys = [...new Set([...body.matchAll(/parsed\.(\w+)/g)].map((m) => m[1]))];
  }
  assert.ok(keys.length >= 3, 'found the keys the loader reads');
  const inSchema = Object.keys(configSchema.properties).filter((k) => k !== '$schema').sort();
  assert.deepEqual(inSchema, [...keys].sort());
  assert.equal(configSchema.additionalProperties, false);
});

test('zn.config.json: the schema limits are the loader limits', () => {
  assert.equal(configSchema.properties.bannedPatterns.maxItems, linearRegex.MAX_PATTERNS);
  assert.equal(configSchema.properties.bannedPatterns.items.maxLength, linearRegex.MAX_PATTERN_LENGTH);
});

test('organization policy: the schema lists exactly the keys checkShape accepts', () => {
  const src = fs.readFileSync(path.join(root, 'lib', 'team', 'policy.js'), 'utf8');
  const body = src.slice(src.indexOf('function checkRule'), src.indexOf('/* Verification'));
  const lists = [...body.matchAll(/onlyKeys\(\s*(\w+)\s*,\s*\[([^\]]*)\]/g)]
    .map((m) => [m[1], [...m[2].matchAll(/'(\w+)'/g)].map((x) => x[1]).sort()]);
  const found = Object.fromEntries(lists);
  const names = (o) => Object.keys(o.properties).sort();
  assert.deepEqual(names(policySchema), found.p);
  assert.deepEqual(names(policySchema.$defs.rule), found.r);
  assert.deepEqual(names(policySchema.$defs.detector), found.d);
  assert.deepEqual(names(policySchema.properties.redaction), found.p.includes('redaction') ? ['ner', 'pii'] : []);
  assert.ok(body.includes("onlyKeys(p.redaction, ['pii', 'ner'])"), 'redaction keys are still pii and ner');
  for (const o of [policySchema, policySchema.$defs.rule, policySchema.$defs.detector, policySchema.properties.redaction]) {
    assert.equal(o.additionalProperties, false);
  }
});

/* ---------------- the same verdict ---------------- */

function loaderVerdict(text) {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-schema-'));
  try {
    fs.writeFileSync(path.join(dir, 'zn.config.json'), text);
    process.chdir(dir);
    return rules.loadCustomConfig(true).errors.length === 0;
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('zn.config.json: the loader and the schema accept and refuse the same files', () => {
  const longPattern = 'a'.repeat(linearRegex.MAX_PATTERN_LENGTH + 1);
  const cases = [
    ['empty object', {}, true],
    ['all keys', { bannedPatterns: ['SECRET-[0-9]{4}'], forbiddenPaths: ['.env.production'], strict: true }, true],
    ['with $schema', { $schema: 'https://usezn.com/schemas/zn.config.schema.json', strict: false }, true],
    ['empty lists', { bannedPatterns: [], forbiddenPaths: [] }, true],
    ['patterns not a list', { bannedPatterns: 'x' }, false],
    ['pattern not a string', { bannedPatterns: [1] }, false],
    ['empty pattern', { bannedPatterns: [''] }, false],
    ['pattern too long', { bannedPatterns: [longPattern] }, false],
    ['too many patterns', { bannedPatterns: Array.from({ length: linearRegex.MAX_PATTERNS + 1 }, (_, i) => 'p' + i) }, false],
    ['paths not a list', { forbiddenPaths: '.env' }, false],
    ['path not a string', { forbiddenPaths: [1] }, false],
  ];
  for (const [name, doc, valid] of cases) {
    assert.equal(loaderVerdict(JSON.stringify(doc)), valid, `loader: ${name}`);
    assert.equal(configValid(doc), valid, `schema: ${name}`);
  }
  // The top level must be an object, in both.
  for (const text of ['[]', '"x"', 'null', '3']) {
    assert.equal(loaderVerdict(text), false, `loader: ${text}`);
    assert.equal(configValid(JSON.parse(text)), false, `schema: ${text}`);
  }
});

test('zn.config.json: the schema flags a key the loader does not read, so a typo shows in the editor', () => {
  assert.equal(configValid({ forbidenPaths: ['.env'] }), false);
});

const ORG = 'org_AbCdEfGh12';
function goodRule(extra) { return Object.assign({ secret: 'PROD_*', agents: ['*'] }, extra); }
function goodPolicy(extra) {
  return Object.assign({
    org: ORG, version: 3, issued_at: '2026-12-10T08:00:00Z', expires_at: '2026-12-11T08:00:00Z', rules: [goodRule()],
  }, extra);
}

test('organization policy: checkShape and the schema accept and refuse the same policies', () => {
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const noOrg = goodPolicy();
  delete noOrg.org;
  const cases = [
    ['minimal', goodPolicy(), true],
    ['no rules', goodPolicy({ rules: [] }), true],
    ['full rule', goodPolicy({ rules: [goodRule({ mode: 'proxy', allowHosts: ['api.stripe.com', '*.example.com:8443'], allowCommands: ['curl', 'git push'], injectAt: 'header', deny: true, reason: 'No production credentials' })] }), true],
    ['detector and redaction', goodPolicy({ detectors: [{ id: 'internal_token', pattern: 'itk_[a-z0-9]{20}', type: 'INTERNAL_TOKEN' }], redaction: { pii: true, ner: false } }), true],
    ['fractional seconds and offset', goodPolicy({ issued_at: '2026-12-10T08:00:00.123+01:00' }), true],
    ['200 rules', goodPolicy({ rules: many(200, (i) => goodRule({ secret: 'S' + i })) }), true],
    ['201 rules', goodPolicy({ rules: many(201, (i) => goodRule({ secret: 'S' + i })) }), false],
    ['unknown policy key', goodPolicy({ extra: 1 }), false],
    ['missing org', noOrg, false],
    ['bad org', goodPolicy({ org: 'acme' }), false],
    ['version 0', goodPolicy({ version: 0 }), false],
    ['version as text', goodPolicy({ version: '3' }), false],
    ['date without zone', goodPolicy({ issued_at: '2026-12-10T08:00:00' }), false],
    ['rule without agents', goodPolicy({ rules: [{ secret: 'X' }] }), false],
    ['empty agents', goodPolicy({ rules: [goodRule({ agents: [] })] }), false],
    ['duplicate agents', goodPolicy({ rules: [goodRule({ agents: ['codex', 'codex'] })] }), false],
    ['lower-case secret', goodPolicy({ rules: [goodRule({ secret: 'prod_key' })] }), false],
    ['unknown rule key', goodPolicy({ rules: [goodRule({ allow: true })] }), false],
    ['bad mode', goodPolicy({ rules: [goodRule({ mode: 'copy' })] }), false],
    ['bad injectAt', goodPolicy({ rules: [goodRule({ injectAt: 'cookie' })] }), false],
    ['deny as text', goodPolicy({ rules: [goodRule({ deny: 'yes' })] }), false],
    ['deny and warn', goodPolicy({ rules: [goodRule({ deny: true, warn: true })] }), false],
    ['deny and warn false', goodPolicy({ rules: [goodRule({ deny: true, warn: false })] }), true],
    ['bad host', goodPolicy({ rules: [goodRule({ allowHosts: ['https://a.example.com'] })] }), false],
    ['bad command', goodPolicy({ rules: [goodRule({ allowCommands: ['rm -rf $HOME'] })] }), false],
    ['empty reason', goodPolicy({ rules: [goodRule({ reason: '' })] }), false],
    ['reason too long', goodPolicy({ rules: [goodRule({ reason: 'x'.repeat(201) })] }), false],
    ['short detector pattern', goodPolicy({ detectors: [{ id: 'a', pattern: 'abc', type: 'T' }] }), false],
    ['detector type lower case', goodPolicy({ detectors: [{ id: 'a', pattern: 'abcd', type: 't' }] }), false],
    ['redaction value not boolean', goodPolicy({ redaction: { pii: 1 } }), false],
    ['redaction unknown key', goodPolicy({ redaction: { names: true } }), false],
  ];
  for (const [name, doc, valid] of cases) {
    assert.equal(policy.checkShape(doc) === null, valid, `checkShape: ${name}`);
    assert.equal(policyValid(doc), valid, `schema: ${name}`);
  }
});

test('organization policy: checks that need code are refused by checkShape and left to it', () => {
  // These compare two fields or two entries, or look at characters in a way JSON Schema cannot express with the
  // keywords used here. The schema says so in its descriptions.
  const runtimeOnly = [
    ['lifetime over 7 days', goodPolicy({ expires_at: '2026-12-20T08:00:00Z' })],
    ['expires before issued', goodPolicy({ expires_at: '2026-12-09T08:00:00Z' })],
    ['duplicate detector id', goodPolicy({ detectors: [{ id: 'a', pattern: 'abcd', type: 'T' }, { id: 'a', pattern: 'efgh', type: 'T' }] })],
    ['control character in reason', goodPolicy({ rules: [goodRule({ reason: 'line\nbreak' })] })],
  ];
  for (const [name, doc] of runtimeOnly) {
    assert.notEqual(policy.checkShape(doc), null, `checkShape: ${name}`);
    assert.equal(policyValid(doc), true, `schema (shape only): ${name}`);
  }
});

/* ---------------- the examples in the docs ---------------- */

// A fenced block that follows a line `<!-- zn-schema: <name> -->` is checked against that schema. For
// `org-policy.rules` every line of the block is one rule.
function docExamples(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const out = [];
  const re = /<!-- zn-schema: ([\w.-]+) -->\n```(\w*)\n([\s\S]*?)\n```/g;
  let m;
  while ((m = re.exec(text))) out.push({ target: m[1], lang: m[2], body: m[3], file: path.basename(file) });
  return out;
}

const repoRoot = path.resolve(root, '..', '..');
const examples = [
  ...docExamples(path.join(root, 'README.md')),
  ...docExamples(path.join(repoRoot, 'docs', 'team.md')),
];

test('docs: there is an example for each schema', () => {
  const targets = new Set(examples.map((e) => e.target));
  assert.ok(targets.has('zn.config.json'), 'an example of zn.config.json');
  assert.ok(targets.has('org-policy.rules'), 'an example of policy rules');
});

test('docs: every marked example is valid for its schema', () => {
  for (const ex of examples) {
    if (ex.target === 'zn.config.json') {
      const doc = JSON.parse(ex.body);
      assert.equal(configValid(doc), true, `${ex.file}: ${validate(configSchema, doc, configSchema)}`);
      assert.equal(loaderVerdict(ex.body), true, `${ex.file}: the loader accepts it`);
    } else if (ex.target === 'org-policy.rules') {
      for (const line of ex.body.split('\n').filter((l) => l.trim())) {
        const rule = JSON.parse(line);
        assert.equal(validate(policySchema.$defs.rule, rule, policySchema), null, `${ex.file}: ${line}`);
        assert.equal(policy.checkShape(goodPolicy({ rules: [rule] })), null, `${ex.file}: checkShape ${line}`);
      }
    } else {
      assert.fail(`unknown schema marker ${ex.target}`);
    }
  }
});

test('package: the schemas are part of the npm package and have a stable address', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('schemas/'));
  assert.equal(configSchema.$id, 'https://usezn.com/schemas/zn.config.schema.json');
  assert.equal(policySchema.$id, 'https://usezn.com/schemas/org-policy.schema.json');
});
