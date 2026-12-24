'use strict';

// A typo in a protection key of zn.config.json must not leave that protection off.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rules = require('../lib/rules');

function inProject(text, fn) {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-rules-keys-'));
  const realWrite = process.stderr.write;
  const said = [];
  try {
    fs.writeFileSync(path.join(dir, 'zn.config.json'), text);
    process.chdir(dir);
    process.stderr.write = (chunk) => { said.push(String(chunk)); return true; };
    rules.loadCustomConfig(true);
    return fn(said);
  } finally {
    process.stderr.write = realWrite;
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
    rules.loadCustomConfig(true);
  }
}

test('a misspelled forbiddenPaths blocks until fixed and names the closest key', () => {
  inProject('{"forbidenPaths":["secrets/"]}', () => {
    const cfg = rules.loadCustomConfig(true);
    assert.match(cfg.errors[0], /"forbidenPaths".*did you mean "forbiddenPaths"/);
    const res = rules.evaluate('hello');
    assert.equal(res.verdict, 'block');
    assert.equal(res.rule, 'custom:invalid_rules');
  });
});

test('misspelled bannedPatterns and strict (swap, case, missing letter) block too', () => {
  for (const [bad, good] of [['bannedPattern', 'bannedPatterns'], ['strcit', 'strict'], ['stict', 'strict'], ['Strict', 'strict'], ['forbiddenpaths', 'forbiddenPaths']]) {
    inProject(JSON.stringify({ [bad]: true }), () => {
      const cfg = rules.loadCustomConfig(true);
      assert.ok(cfg.errors.some((e) => e.includes(`"${good}"`)), `${bad} -> ${good}: ${cfg.errors.join(';')}`);
    });
  }
});

test('an unrelated unknown key warns once on stderr and does not block', () => {
  inProject('{"owner":"team-a","owner2":1,"forbiddenPaths":["secrets/"]}', (said) => {
    const cfg = rules.loadCustomConfig(true);
    assert.deepEqual(cfg.errors, []);
    rules.loadCustomConfig(true);
    const mine = said.filter((l) => l.includes('"owner"'));
    assert.equal(mine.length, 1);
    assert.equal(rules.evaluate('hello').verdict, 'allow');
  });
});

test('the correct keys read as before', () => {
  inProject('{"forbiddenPaths":["secrets/"],"strict":true,"bannedPatterns":["nope"]}', (said) => {
    const cfg = rules.loadCustomConfig(true);
    assert.deepEqual(cfg.errors, []);
    assert.equal(cfg.strict, true);
    assert.deepEqual(said, []);
  });
});

test('strict as text: "true" is strict (with a notice), any other non-boolean blocks', () => {
  inProject('{"strict":"true"}', (said) => {
    const cfg = rules.loadCustomConfig(true);
    assert.equal(cfg.strict, true);
    assert.deepEqual(cfg.errors, []);
    assert.ok(said.some((l) => l.includes('strict')));
  });
  for (const v of ['"yes"', '1', 'null', '[]']) {
    inProject(`{"strict":${v}}`, () => {
      const cfg = rules.loadCustomConfig(true);
      assert.ok(cfg.errors.includes('strict must be true or false'), v);
    });
  }
});

test('wrong types of the list keys still block (not treated as absent)', () => {
  inProject('{"forbiddenPaths":"secrets/"}', () => {
    assert.ok(rules.loadCustomConfig(true).errors.length > 0);
  });
  inProject('{"bannedPatterns":"nope"}', () => {
    assert.ok(rules.loadCustomConfig(true).errors.length > 0);
  });
});

test('a top-level $schema key is accepted silently: no notice, no block', () => {
  inProject('{"$schema":"https://usezn.com/schemas/zn.config.schema.json","strict":true}', (said) => {
    const cfg = rules.loadCustomConfig(true);
    assert.deepEqual(cfg.errors, []);
    assert.equal(cfg.strict, true);
    assert.deepEqual(said, []);
  });
});
