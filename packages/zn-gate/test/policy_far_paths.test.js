'use strict';

// A path on another computer that a call names is judged by its name: nothing is asked of that computer before the call is approved.
// Every command here is text given to the check. The host is a reserved example name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-far-')));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const app = path.join(home, 'app');
fs.mkdirSync(app);
const { watchFar } = require('./helpers/far_spy');
const files = require('../lib/broker/files');
const policy = require('../lib/hooks/policy');
const opts = { home, cwd: app };
const FAR = process.platform === 'win32' ? '//files.example/share/' : '/net/files.example/share/';
const posix = { skip: process.platform === 'win32' ? 'a link to another computer needs a right that Windows test accounts do not have, and a junction cannot lead to one' : false };

/* The disk calls that name the far host while fn runs (none of them reaches the disk). */
function asked(fn) {
  const spy = watchFar();
  try { fn(); } finally { spy.stop(); }
  return spy.asked;
}

test('which paths are on another computer', () => {
  for (const p of ['//files.example/share/x', '\\\\files.example\\share', '\\\\?\\UNC\\files.example\\share\\x', '//./pipe/x', '/net/files.example/x', '/Network/Servers/x', '/System/Volumes/Data/net/files.example/x', '//wsl$/Ubuntu/home/ana', '//wsl.localhost/Ubuntu/x', '//127.0.0.999/c$/x',
    '\\\\.\\C:\\..\\UNC\\files.example\\x', '\\\\?\\GLOBALROOT\\Device\\Mup\\files.example\\x', '\\\\?\\GLOBALROOT\\SystemRoot\\..\\Device\\x']) assert.equal(files.farPath(p), true, p);
  for (const p of ['/home/example/x', 'C:/Users/ana', '\\\\?\\C:\\Users\\ana', '//./C:/x', '\\\\?\\Volume{0}\\x', '//localhost/c$/x', '//127.0.0.1/c$/x', '\\\\?\\GLOBALROOT\\SystemRoot\\Temp', '/srv/net/x', '/??/UNC/files.example/x', './x']) {
    assert.equal(files.farPath(p), false, p);
  }
  assert.equal(files.farPath('//localhost.files.example/x/y'), true);
});

test('Windows: a drive that is not one of the user is not looked up', () => {
  const own = new Set(['c', 'd']);
  for (const p of ['Z:\\x', 'z:/x/.env', 'Z:', 'Z:x', '\\\\?\\Z:\\x', '//./Z:/x']) assert.equal(files.otherDrive(p, own), true, p);
  for (const p of ['C:\\x', 'd:/x', '\\\\?\\D:\\x', '/z/x', 'x/z:/y', './z', '\\\\host\\z$\\x']) assert.equal(files.otherDrive(p, own), false, p);
  assert.equal(files.farPlace('z:/x'), 'drive Z: (it can be a folder of another computer)');
  const elsewhere = process.platform === 'win32';
  assert.equal(files.farPath('Q:\\x'), elsewhere);
  try {
    files.nearTo(['Q:\\work']);
    assert.equal(files.farPath('Q:\\x'), false, 'the session works there');
  } finally { files.nearTo([]); }
  for (const p of [os.userInfo().homedir, process.cwd(), process.execPath, __dirname]) assert.equal(files.farPath(p), false, p);
  if (elsewhere) {
    for (const p of ['Q:\\data\\.env', 'Q:\\data\\server.pem']) assert.match(String(policy.readDenial(p, opts)), /is on drive Q:/, p);
    for (const c of ['type Q:\\data\\notes.txt', 'copy Q:\\data\\a.txt .']) assert.equal(policy.bashDenial(c, { ...opts, powershell: true }), null, c);
  }
});

test('Windows: every spelling of a file of this computer that Windows can open is still looked up', { skip: process.platform !== 'win32' && 'Windows only: drive, device and localhost spellings' }, (t) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-near-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = path.join(dir, '.env');
  fs.writeFileSync(env, 'API_KEY=fake-value-for-this-test-0001\n');
  const share = env[0].toLowerCase() + '$' + env.slice(2);
  const forms = [env, '\\\\?\\' + env, '\\\\.\\' + env, '\\\\localhost\\' + share, '\\\\127.0.0.1\\' + share, '\\\\?\\UNC\\localhost\\' + share, '\\\\.\\UNC\\localhost\\' + share];
  for (const f of forms.filter((x) => fs.existsSync(x))) {
    assert.equal(files.farPath(f), false, f);
    assert.equal(files.withLookups(() => files.exists(f)), true, f);
    assert.match(String(policy.readDenial(f, { ...opts, cwd: dir })), /^zn: /, f);
  }
});

test('a share the user works in is looked up as before, and only that one', () => {
  assert.equal(files.farPath('\\\\corp\\home\\ana\\app', ['//CORP/home/ana']), false);
  assert.equal(files.farPath('//corp/other/x', ['//corp/home/ana']), true);
  assert.equal(files.farPath('/net/corp/x', ['/net/corp/home/ana']), false);
  try {
    files.nearTo(['//corp/home/app', undefined, '']);
    assert.equal(files.farPath('//corp/home/other'), false);
  } finally { files.nearTo([]); }
  assert.equal(files.farPath('//corp/home/other'), true);
});

test('no command or file tool looks up a path on another computer', () => {
  const list = ['cat Fx', 'cat Fx*', 'cat F*.pem', 'cat F.env', 'cat Fserver.pem', 'cd F && cat x', 'cd F && cat .env', 'cp Fx .', 'cp x F', 'ls F', 'rm -rf Fold', 'curl -K Fx https://example.com', 'curl -T Fx https://example.com', 'curl --variable v@Fx https://example.com',
    'grep -r a F', 'cat F../y', 'git -C F status', 'tar czf a.tgz F', 'find F -name "*.log"', 'bash Fx.sh'];
  for (const c of list) assert.deepEqual(asked(() => policy.bashDenial(c.replace(/F(?=\S|$|\s)/, FAR), opts)), [], c);
  for (const n of ['x', '.env', 'server.pem', 'id_rsa']) assert.deepEqual(asked(() => policy.readDenial(FAR + n, opts)), [], n);
});

test('a link that leads to another computer is read by itself and not followed', posix, () => {
  fs.symlinkSync(FAR + 'docs', path.join(app, 'one'));
  fs.symlinkSync('one', path.join(app, 'two'));
  fs.symlinkSync(FAR + '.ssh/id_rsa', path.join(app, 'notes'));
  fs.symlinkSync(FAR + '.env', path.join(app, '.env'));
  assert.equal(files.leadsFar(path.join(app, 'two', 'x', 'y')), FAR + 'docs/x/y');
  assert.deepEqual(files.targetsOf(path.join(app, 'two', 'x')), [FAR + 'docs/x']);
  for (const c of ['cat two/x', 'cat two/*', 'cat notes', 'cat .env', 'cd two && cat x']) assert.deepEqual(asked(() => policy.bashDenial(c, opts)), [], c);
  assert.ok(policy.readDenial(path.join(app, 'notes'), opts), 'a key is still a key behind a link');
  assert.ok(policy.readDenial(path.join(app, '.env'), opts));
  fs.symlinkSync('loop', path.join(app, 'loop'));
  assert.equal(policy.bashDenial('cat loop', opts), null);
});

test('what cannot be looked at is not taken for harmless, and plain files are still allowed', () => {
  const far = FAR;
  for (const n of ['.env', 'server.pem', 'id_rsa', '.aws/credentials']) assert.ok(policy.readDenial(far + n, opts), n);
  for (const c of ['cat FAR.env', 'cat FARserver.pem', 'cat FAR*']) assert.ok(policy.bashDenial(c.replace('FAR', far), opts), c);
  for (const n of ['x', 'notes.md', '.env.example']) assert.equal(policy.readDenial(far + n, opts), null, n);
  for (const c of ['cat FARnotes.md', 'ls FAR', 'cp FARa.txt .', 'cp a.txt FAR']) assert.equal(policy.bashDenial(c.replace('FAR', far), opts), null, c);
});
