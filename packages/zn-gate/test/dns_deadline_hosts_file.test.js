'use strict';
// hostsEntries reads a hosts file given as its second argument. These tests write a fake one into a temporary folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { hostsEntries } = require('../lib/dns-deadline');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-hosts-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let count = 0;

function fakeHosts(text) {
  const file = path.join(dir, 'hosts-' + (count += 1));
  fs.writeFileSync(file, text);
  return file;
}

test('comment lines are skipped', () => {
  const f = fakeHosts([
    '# 192.0.2.1 api.example.com',
    '   # 192.0.2.2 api.example.com',
    '198.51.100.3 api.example.com',
    '',
  ].join('\n'));
  assert.deepStrictEqual(hostsEntries('api.example.com', f), [{ address: '198.51.100.3', family: 4 }]);
});

test('a file with only comments gives no entry', () => {
  const f = fakeHosts('# 192.0.2.1 api.example.com\n#203.0.113.4 api.example.com\n');
  assert.deepStrictEqual(hostsEntries('api.example.com', f), []);
});

test('tab separators work', () => {
  const f = fakeHosts('192.0.2.10\tapi.example.com\n203.0.113.11\t\tother.example.com\t api.example.com\n');
  assert.deepStrictEqual(hostsEntries('api.example.com', f), [
    { address: '192.0.2.10', family: 4 },
    { address: '203.0.113.11', family: 4 },
  ]);
});

test('IPv6 addresses are returned with family 6', () => {
  const f = fakeHosts('2001:db8::5 api.example.com\n192.0.2.6 api.example.com\n');
  assert.deepStrictEqual(hostsEntries('api.example.com', f), [
    { address: '2001:db8::5', family: 6 },
    { address: '192.0.2.6', family: 4 },
  ]);
});

test('an alias on the same line is found', () => {
  const f = fakeHosts('198.51.100.7 www.example.com api.example.com files.example.com\n');
  assert.deepStrictEqual(hostsEntries('files.example.com', f), [{ address: '198.51.100.7', family: 4 }]);
  assert.deepStrictEqual(hostsEntries('api.example.com', f), [{ address: '198.51.100.7', family: 4 }]);
  assert.deepStrictEqual(hostsEntries('other.example.com', f), []);
});

test('a missing file returns an empty list', () => {
  assert.deepStrictEqual(hostsEntries('api.example.com', path.join(dir, 'no-such-hosts')), []);
});
