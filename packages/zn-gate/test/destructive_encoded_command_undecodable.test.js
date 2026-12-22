'use strict';

// A PowerShell -EncodedCommand value that cannot be decoded (not base64, a length no base64 text has, bad padding,
// empty, or bytes that are not UTF-16LE text) is refused, not allowed. Fictitious values only; nothing here is run.
// Python twin: tests/test_destructive_encoded_command_decisions.py (same cases).

process.env.ZN_STATS = 'off';

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand, denial } = require('../lib/destructive');

const FLAGS = ['-enc', '-EncodedCommand', '-ENCODEDCOMMAND', '-e', '-ec', '/ec', '/e'];
const UNDECODABLE = ['block', 'destructive:encoded_command_undecodable'];
const enc = (text) => Buffer.from(text, 'utf16le').toString('base64');
const LONE_SURROGATE = Buffer.from([0x00, 0xd8]).toString('base64');

function rule(cmd) {
  const r = checkCommand(cmd);
  return [r.verdict, r.rule];
}

test('an encoded value that cannot be decoded is refused in every flag form', () => {
  for (const flag of FLAGS) {
    for (const value of ['!!!!', 'abcde', 'QUJD===', "''", LONE_SURROGATE]) {
      assert.deepEqual(rule('pwsh ' + flag + ' ' + value), UNDECODABLE, flag + ' ' + value);
    }
  }
});

test('an undecodable value after other options is refused, with a clear reason', () => {
  assert.deepEqual(rule('powershell -NoProfile -NonInteractive -enc !!!!'), UNDECODABLE);
  assert.match(checkCommand('pwsh -enc !!!!').reason, /encoded command that could not be decoded/);
});

test('valid encoded commands are still decided by what they run', () => {
  for (const flag of FLAGS) {
    assert.deepEqual(rule('pwsh ' + flag + ' ' + enc('Get-ChildItem')), ['allow', 'none']);
    assert.deepEqual(rule('pwsh -NoProfile ' + flag + ' ' + enc('Remove-Item -Recurse -Force C:\\ #')), ['block', 'destructive:rm_root_home']);
  }
  const odd = Buffer.concat([Buffer.from('Get-ChildItem', 'utf16le'), Buffer.from([1])]).toString('base64');
  assert.deepEqual(rule('pwsh -enc ' + odd), ['allow', 'none']);
  assert.deepEqual(rule('pwsh -NoProfile -enc'), ['allow', 'none']);
});

test('a rule list with nothing enabled does not refuse an undecodable value, the default list does', () => {
  assert.equal(denial('pwsh -enc !!!!', []), null);
  assert.match(denial('pwsh -enc !!!!', ['rm_root_home', 'disk_overwrite']), /encoded command that could not be decoded/);
});
