'use strict';

// readableWindowsCommand() with argument lists that need care: spaces,
// embedded quotes, trailing backslashes, empty arguments and cmd.exe style
// names. Each case builds an encoded windowsCommand() result and checks the
// exact readable text that comes back. The function is pure, so these tests
// run on every operating system.

const test = require('node:test');
const assert = require('node:assert/strict');

const sq = require('../lib/shell-quote');

const FLAGS = ' -NoProfile -NonInteractive ';
const HEAD = sq.powershellExe() + FLAGS;

function encodedFor(program, args) {
  const encoded = sq.windowsCommand(program, args, [], { encoded: true });
  assert.ok(encoded.startsWith(HEAD + '-EncodedCommand '), encoded);
  return encoded;
}

function readable(script) {
  return HEAD + '-Command "' + script + '"';
}

test('arguments with spaces stay whole inside single quotes', () => {
  const cmd = encodedFor('C:/Program Files/Example/zn.exe', ['hook', 'a b', '  two  spaces ']);
  assert.equal(sq.readableWindowsCommand(cmd),
    readable("& 'C:/Program Files/Example/zn.exe' 'hook' 'a b' '  two  spaces '"));
});

test('embedded double quotes are kept and single quotes are doubled', () => {
  const cmd = encodedFor('C:/example/zn.exe', ['say "hi"', "it's", 'it\u2019s', "''"]);
  assert.equal(sq.readableWindowsCommand(cmd),
    readable("& 'C:/example/zn.exe' 'say \"hi\"' 'it''s' 'it\u2019\u2019s' ''''''"));
});

test('backslashes, trailing ones included, are written as forward slashes', () => {
  const cmd = encodedFor('C:\\example\\zn.exe', ['C:\\example\\dir with space\\', 'end\\\\', '\\']);
  assert.equal(sq.readableWindowsCommand(cmd),
    readable("& 'C:/example/zn.exe' 'C:/example/dir with space/' 'end//' '/'"));
});

test('empty arguments are kept as empty quoted strings', () => {
  const cmd = encodedFor('zn.exe', ['', 'middle', '']);
  assert.equal(sq.readableWindowsCommand(cmd), readable("& 'zn.exe' '' 'middle' ''"));
  assert.equal(sq.readableWindowsCommand(encodedFor('zn.exe', [])), readable("& 'zn.exe'"));
});

test('cmd.exe style names and variables are returned as plain text', () => {
  const cmd = encodedFor('cmd.exe', ['/c', 'echo', '%USERPROFILE%', '!EXAMPLE!']);
  assert.equal(sq.readableWindowsCommand(cmd),
    readable("& 'cmd.exe' '/c' 'echo' '%USERPROFILE%' '!EXAMPLE!'"));
});

test('the %SystemRoot% and bare powershell.exe heads are kept as written', () => {
  const script = "& 'C:/example/zn.exe' 'a b' ''";
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  for (const head of [sq.CMD_POWERSHELL, 'powershell.exe', 'C:/WINDOWS/system32/WindowsPowerShell/v1.0/powershell.exe']) {
    assert.equal(sq.readableWindowsCommand(head + FLAGS + '-EncodedCommand ' + enc),
      head + FLAGS + '-Command "' + script + '"', head);
  }
});

test('the readable form is returned unchanged when read again', () => {
  const once = sq.readableWindowsCommand(encodedFor('C:/example/zn.exe', ['a b', '', 'end\\']));
  assert.equal(sq.readableWindowsCommand(once), once);
  const plain = sq.windowsCommand('C:/example/zn.exe', ['a b', '', 'end\\']);
  assert.equal(plain, once);
});
