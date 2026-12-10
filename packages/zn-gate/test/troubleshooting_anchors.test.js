'use strict';
// Messages that end with "More: <troubleshooting page>#<section>" must point at a section that exists.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const m = require('../lib/messages');
const reset = require('../lib/vault/reset');

const ROOT = path.join(__dirname, '..', '..', '..');
const PAGE = fs.readFileSync(path.join(ROOT, 'docs', 'troubleshooting.md'), 'utf8');
const BASE = 'https://usezn.com/docs/zn-gate/troubleshooting/#';

function slug(heading) {
  return heading.trim().toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
}

const ANCHORS = new Set(PAGE.split(/\r?\n/).filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));

function anchorOf(url) {
  assert.ok(url.startsWith(BASE), 'points at a section of the troubleshooting page: ' + url);
  return url.slice(BASE.length);
}

test('printed troubleshooting links name a section that exists in the page', () => {
  const urls = [
    m.TROUBLESHOOTING_VAULT_URL,
    m.TROUBLESHOOTING_AUDIT_URL,
    (reset.UNREADABLE_HINT.match(/More: (\S+)/) || [])[1],
  ];
  const py = fs.readFileSync(path.join(ROOT, 'packages', 'zn-gate-py', 'src', 'zn_gate', 'stats.py'), 'utf8');
  urls.push((py.match(/WHY_HINT = ".*?(https:\/\/\S+?)"/) || [])[1]);
  for (const url of urls) {
    assert.ok(url, 'a link was found');
    assert.ok(ANCHORS.has(anchorOf(url)), 'section exists for ' + url);
  }
});
