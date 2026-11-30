'use strict';
process.env.ZN_STATS = 'off';

// A read-only disk and a full temporary folder reach a person in plain words that name the folder and the
// setting that moves it (ZN_HOME, TMPDIR). Errors are simulated: no real disk is changed, no root needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { fsErrorText } = require('../lib/errors');
const { tempDir } = require('./helpers/tmp');

const RAW = /\b(?:EACCES|EPERM|ENOENT|ENOSPC|EROFS)\b/;
const sys = (code, p) => Object.assign(new Error(code + ': simulated, \'' + p + '\''), { code, path: p });

test('a read-only zn folder names the folder and points at ZN_HOME', () => {
  const text = fsErrorText(sys('EROFS', '/home/example-user/.zn'), null, { HOME: '/home/example-user' });
  assert.equal(text, '/home/example-user/.zn is on a read-only disk, so zn cannot create or change its own folder there. Set ZN_HOME to a folder on a writable disk, then run the command again.');
  assert.doesNotMatch(text, RAW);
  // A file inside the folder is named the same way.
  assert.match(fsErrorText(sys('EROFS', '/home/example-user/.zn/vault/secrets.age'), null, { HOME: '/home/example-user' }), /^\/home\/example-user\/\.zn\/vault\/secrets\.age is on a read-only disk, so zn cannot create or change its own folder there\. Set ZN_HOME/);
  // A moved zn folder (ZN_HOME) is the one named.
  assert.match(fsErrorText(sys('EROFS', '/srv/zn-state/vault'), null, { ZN_HOME: '/srv/zn-state', HOME: '/home/example-user' }), /Set ZN_HOME to a folder on a writable disk/);
});

test('a read-only file outside the zn folder gets the general read-only sentence, without the ZN_HOME advice', () => {
  const text = fsErrorText(sys('EROFS', '/home/example-user/.claude/settings.json'), null, { HOME: '/home/example-user' });
  assert.equal(text, '/home/example-user/.claude/settings.json is on a read-only disk, so zn cannot create or change it. Make that disk writable, or use a folder on a writable disk, then try again.');
  assert.doesNotMatch(text, /ZN_HOME/);
  assert.doesNotMatch(text, RAW);
});

test('a full temporary folder names the folder and TMPDIR', () => {
  const env = { HOME: '/home/example-user', TMPDIR: '/home/example-user/tmpwork' };
  const text = fsErrorText(sys('ENOSPC', '/home/example-user/tmpwork/zn-check-ab12/policy.json'), null, env);
  assert.equal(text, 'The temporary folder /home/example-user/tmpwork is full, so zn cannot write /home/example-user/tmpwork/zn-check-ab12/policy.json. Free some space in that folder, or point TMPDIR (TEMP on Windows) at a folder on a disk with room, then try again.');
  assert.doesNotMatch(text, RAW);
  assert.match(fsErrorText(sys('ENOSPC', '/home/example-user/tmpwork/x'), null, Object.assign({ ZN_VERBOSE: '1' }, env)), /^\[ENOSPC\] The temporary folder \/home\/example-user\/tmpwork is full/);
});

test('a full disk outside the temporary folder keeps the disk sentence', () => {
  const env = { HOME: '/home/example-user', TMPDIR: '/home/example-user/tmpwork' };
  assert.equal(fsErrorText(sys('ENOSPC', '/home/example-user/.zn/audit.jsonl'), null, env), 'The disk that holds /home/example-user/.zn/audit.jsonl is full. Free some space, then try again.');
  // A folder that only starts with the same letters is not the temporary folder.
  assert.match(fsErrorText(sys('ENOSPC', '/home/example-user/tmpwork-other/x'), null, env), /^The disk that holds/);
});

test('the message a person sees (humanError) names a read-only zn folder and the ZN_HOME fix', (t) => {
  // Simulated: the path a real zn write would fail on, with the code Node gives for a read-only mount.
  const home = tempDir(t, 'zn-ro-');
  const zhome = path.join(home, '.zn');
  const { humanError } = require('../lib/errors');
  const err = Object.assign(new Error("EROFS: read-only file system, mkdir '" + zhome + "'"), { code: 'EROFS', path: zhome, syscall: 'mkdir' });
  const text = humanError(err, { HOME: home });
  assert.ok(text.startsWith(zhome + ' is on a read-only disk'), text);
  assert.match(text, /Set ZN_HOME to a folder on a writable disk/);
  assert.doesNotMatch(text, RAW);
  assert.doesNotMatch(text, /read-only file system/);
});
