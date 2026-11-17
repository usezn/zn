'use strict';

// The settings module of the package install check: modeOf and the exported constants DEFAULT_NEW_DAYS,
// NOTICE_KINDS and FRESH_HOURS. Pure functions and values: no files, no network.

const test = require('node:test');
const assert = require('node:assert/strict');

const settings = require('../lib/package-check-settings');
const { modeOf, DEFAULT_NEW_DAYS, NOTICE_KINDS, FRESH_HOURS } = settings;

test('modeOf: off when nothing is set', () => {
  assert.equal(modeOf(undefined, undefined), 'off');
  assert.equal(modeOf(null, ''), 'off');
  assert.equal(modeOf(false, undefined), 'off');
  assert.equal(modeOf('off', undefined), 'off');
});

test('modeOf: the config file picks any of the three modes, case-insensitive', () => {
  assert.equal(modeOf('offline', undefined), 'offline');
  assert.equal(modeOf('online', undefined), 'online');
  assert.equal(modeOf('ONLINE', undefined), 'online');
  assert.equal(modeOf('Offline', undefined), 'offline');
  assert.equal(modeOf(true, undefined), 'offline');
});

test('modeOf: unknown settings read as off', () => {
  assert.equal(modeOf('nonsense', undefined), 'off');
  assert.equal(modeOf(1, undefined), 'off');
  assert.equal(modeOf('', undefined), 'off');
  assert.equal(modeOf({}, undefined), 'off');
  assert.equal(modeOf(['online'], undefined), 'off');
});

test('modeOf: the environment can only turn on the offline mode', () => {
  assert.equal(modeOf(undefined, 'offline'), 'offline');
  assert.equal(modeOf(undefined, 'OFFLINE'), 'offline');
  assert.equal(modeOf(undefined, '1'), 'offline');
  assert.equal(modeOf(undefined, 'online'), 'offline');
  assert.equal(modeOf(undefined, 'Online'), 'offline');
  assert.equal(modeOf(undefined, 'yes'), 'off');
  assert.equal(modeOf(undefined, '0'), 'off');
  assert.equal(modeOf('off', 'offline'), 'offline');
  assert.equal(modeOf('nonsense', '1'), 'offline');
});

test('modeOf: the environment never changes a mode set by the config file', () => {
  assert.equal(modeOf('online', 'offline'), 'online');
  assert.equal(modeOf('offline', 'online'), 'offline');
  assert.equal(modeOf(true, 'online'), 'offline');
});

test('DEFAULT_NEW_DAYS is 14 and is what newDaysOf falls back to', () => {
  assert.equal(DEFAULT_NEW_DAYS, 14);
  assert.equal(settings.newDaysOf(undefined), DEFAULT_NEW_DAYS);
  assert.equal(settings.newDaysOf(0), DEFAULT_NEW_DAYS);
  assert.equal(settings.settingsOf({}, undefined, undefined).newDays, DEFAULT_NEW_DAYS);
});

test('NOTICE_KINDS holds exactly the two notice kinds', () => {
  assert.ok(NOTICE_KINDS instanceof Set);
  assert.deepEqual([...NOTICE_KINDS].sort(), ['fresh_version', 'no_lockfile']);
  assert.deepEqual([...settings.noticesOf(true)].sort(), [...NOTICE_KINDS].sort());
});

test('noticesOf(true) returns a copy, not NOTICE_KINDS itself', () => {
  const on = settings.noticesOf(true);
  assert.notEqual(on, NOTICE_KINDS);
  on.delete('fresh_version');
  assert.ok(NOTICE_KINDS.has('fresh_version'));
});

test('FRESH_HOURS is 72', () => {
  assert.equal(FRESH_HOURS, 72);
  assert.ok(Number.isInteger(FRESH_HOURS));
});
