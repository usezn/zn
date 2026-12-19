'use strict';

process.env.ZN_STATS = 'off';

// A write through a link that points at nothing creates the link's target, so the protected-path rules must see that target.
// Everything happens in a temp folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const policy = require('../lib/hooks/policy');
const { realTargetOf } = require('../lib/broker/files');

function withHome(fn) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-dangling-')));
  try {
    const home = path.join(base, 'home');
    const proj = path.join(home, 'proj');
    fs.mkdirSync(path.join(home, '.zn'), { recursive: true });
    fs.mkdirSync(proj, { recursive: true });
    return fn({ base, home, proj, O: { cwd: proj, home, env: {} } });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test('a dangling link to a missing file in the zn folder is refused for a write, with a relative or an absolute target', () => {
  withHome(({ home, proj, O }) => {
    fs.symlinkSync('../.zn/new.json', path.join(proj, 'rel'));
    fs.symlinkSync(path.join(home, '.zn', 'new.json'), path.join(proj, 'abs'));
    assert.ok(policy.writeDenial('rel', O));
    assert.ok(policy.writeDenial('abs', O));
    assert.equal(realTargetOf(path.join(proj, 'rel')), path.join(home, '.zn', 'new.json'));
  });
});

test('a chain of dangling links is followed to the zn folder', () => {
  withHome(({ home, proj, O }) => {
    fs.symlinkSync('b', path.join(proj, 'a'));
    fs.symlinkSync('c', path.join(proj, 'b'));
    fs.symlinkSync('../.zn/new.json', path.join(proj, 'c'));
    assert.ok(policy.writeDenial('a', O));
    // A dangling link in the middle of a path, with a name below it.
    fs.symlinkSync('../.zn/missing-dir', path.join(proj, 'd'));
    assert.ok(policy.writeDenial('d/x.json', O));
  });
});

test('a dangling link to a file outside the protected folders stays allowed, and so does a plain missing file', () => {
  withHome(({ proj, O }) => {
    fs.symlinkSync('../notes/new.txt', path.join(proj, 'ok'));
    fs.symlinkSync('b2', path.join(proj, 'a2'));
    fs.symlinkSync('out.txt', path.join(proj, 'b2'));
    assert.equal(policy.writeDenial('ok', O), null);
    assert.equal(policy.writeDenial('a2', O), null);
    assert.equal(policy.writeDenial('missing.txt', O), null);
  });
});

test('a loop of links is refused instead of followed for ever', () => {
  withHome(({ proj }) => {
    fs.symlinkSync('y', path.join(proj, 'x'));
    fs.symlinkSync('x', path.join(proj, 'y'));
    assert.throws(() => realTargetOf(path.join(proj, 'x')), /too many links/);
  });
});
