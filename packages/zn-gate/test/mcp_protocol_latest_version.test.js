'use strict';

// LATEST_PROTOCOL_VERSION and the fallback of negotiateProtocolVersion: the latest version is the first
// supported one and is an ISO date, an unknown, empty or non-string asked version falls back to it, and a
// supported older version is kept.

const test = require('node:test');
const assert = require('node:assert/strict');
const proto = require('../lib/mcp-protocol');

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

test('LATEST_PROTOCOL_VERSION is the first supported version', () => {
  assert.equal(typeof proto.LATEST_PROTOCOL_VERSION, 'string');
  assert.equal(proto.LATEST_PROTOCOL_VERSION, proto.SUPPORTED_PROTOCOL_VERSIONS[0]);
});

test('LATEST_PROTOCOL_VERSION looks like YYYY-MM-DD and is a real calendar date', () => {
  const v = proto.LATEST_PROTOCOL_VERSION;
  assert.match(v, ISO_DATE);
  const d = new Date(v + 'T00:00:00Z');
  assert.ok(!Number.isNaN(d.getTime()), v);
  assert.equal(d.toISOString().slice(0, 10), v);
});

test('every supported version is YYYY-MM-DD and none is newer than the latest', () => {
  for (const v of proto.SUPPORTED_PROTOCOL_VERSIONS) {
    assert.match(v, ISO_DATE, v);
    assert.ok(v <= proto.LATEST_PROTOCOL_VERSION, v);
  }
  assert.equal(new Set(proto.SUPPORTED_PROTOCOL_VERSIONS).size, proto.SUPPORTED_PROTOCOL_VERSIONS.length);
});

test('an unknown version string falls back to the latest', () => {
  for (const v of ['2000-01-01', '2999-12-31', 'latest', 'not-a-version', '2025-6-18', ' 2025-06-18', '2025-06-18 ', '2025/06/18']) {
    assert.equal(proto.negotiateProtocolVersion({ protocolVersion: v }), proto.LATEST_PROTOCOL_VERSION, JSON.stringify(v));
  }
});

test('an empty or missing version falls back to the latest', () => {
  assert.equal(proto.negotiateProtocolVersion({ protocolVersion: '' }), proto.LATEST_PROTOCOL_VERSION);
  assert.equal(proto.negotiateProtocolVersion({}), proto.LATEST_PROTOCOL_VERSION);
  assert.equal(proto.negotiateProtocolVersion(undefined), proto.LATEST_PROTOCOL_VERSION);
  assert.equal(proto.negotiateProtocolVersion(null), proto.LATEST_PROTOCOL_VERSION);
});

test('a non-string version falls back to the latest', () => {
  const older = proto.SUPPORTED_PROTOCOL_VERSIONS[1];
  for (const v of [0, 20250618, false, null, [older], { toString: () => older }, new String(older)]) {
    assert.equal(proto.negotiateProtocolVersion({ protocolVersion: v }), proto.LATEST_PROTOCOL_VERSION, typeof v);
  }
});

test('a supported older version is kept', () => {
  const older = proto.SUPPORTED_PROTOCOL_VERSIONS.slice(1);
  assert.ok(older.length > 0);
  for (const v of older) {
    assert.notEqual(v, proto.LATEST_PROTOCOL_VERSION);
    assert.equal(proto.negotiateProtocolVersion({ protocolVersion: v }), v);
  }
});
