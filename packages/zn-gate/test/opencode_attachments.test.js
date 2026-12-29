'use strict';
process.env.ZN_STATS = 'off';

// OpenCode 2.x reads the files attached to a message after its prompt hook, so zn checks each of them there: the path like a file the agent
// reads, then the content. Every value is a generated fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers/tmp');
const { getAdapter } = require('../lib/agents');
const { handle } = require('../lib/hooks/runner');
const { generateAll } = require('./fixtures/fake_secrets');

const AWS = generateAll(5150, { perType: 1, piiPerType: 1 }).secrets.find((s) => s.type === 'aws_access_key_id').value;
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from([0, 0, 0, 1, 0xff, 0xfe])]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n%'), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0, 0x9c]), Buffer.from('\nstream')]);
const BMP = Buffer.concat([Buffer.from('BM'), Buffer.from([70, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0, 1, 0, 0, 0, 0xff])]);
const data = (bytes, mime = 'text/plain') => 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64');

function project(t) {
  const home = tempDir(t, 'zn-oc-att-');
  const app = path.join(home, 'app');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  const put = (name, content) => { const f = path.join(app, name); fs.writeFileSync(f, content); return pathToFileURL(f).href; };
  const send = async (more) => (await handle(getAdapter('opencode'), { hook: 'chat.attachment', sessionID: 's', cwd: app, shell: 'bash', platform: process.platform, ...more }, { home })).output;
  return { home, app, put, send };
}
const denied = (r, re) => { assert.equal(r.action, 'deny', JSON.stringify(r)); assert.match(r.message, re); assert.ok(!r.message.includes(AWS), 'the value is not repeated'); };

test('an attached file is refused by its path like a read, and by a secret in its content', async (t) => {
  const p = project(t);
  denied(await p.send({ uri: p.put('.env', 'API_KEY=' + AWS + '\n') }), /\.env/);
  const config = p.put('config.json', JSON.stringify({ aws: AWS }));
  denied(await p.send({ uri: config }), /a file attached to it contains a secret \([a-z]/);
  denied(await p.send({ uri: config + '?start=40&end=41' }), /contains a secret/);
  denied(await p.send({ uri: data('key: ' + AWS) }), /contains a secret/);
  denied(await p.send({ uri: 'data:text/plain,key%3A%20' + AWS }), /contains a secret/);
  denied(await p.send({ uri: data(PNG, 'image/png'), name: AWS + '.png' }), /contains a secret/);
  denied(await p.send({ uri: data('fine'), description: 'key ' + AWS }), /contains a secret/);
  denied(await p.send({ uri: data(['-----BEGIN', 'PRIVATE KEY-----\n' + 'QUFBQUFBQUFBQUFB\n'.repeat(3) + '-----END', 'PRIVATE KEY-----'].join(' ')) }), /contains a secret \(a private key\)/);
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(p.app, '.env'), path.join(p.app, 'notes.txt'));
    denied(await p.send({ uri: pathToFileURL(path.join(p.app, 'notes.txt')).href }), /secret/);
  }
});

test('text without a secret, an image and a folder are sent', async (t) => {
  const p = project(t);
  for (const uri of [p.put('app.js', 'const password = readPassword();\nconst token = process.env.TOKEN;\n'), p.put('empty.txt', ''), p.put('shot.png', PNG), p.put('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'),
    pathToFileURL(path.join(p.app, 'src')).href, data('hello there'), data(PNG, 'image/png'), data(BMP), 'data:,hello%20there', data('')]) {
    assert.deepEqual(await p.send({ uri, name: 'a file' }), { action: 'none' }, uri.slice(0, 60));
  }
});

test('the names in an attached folder are read, because OpenCode sends them', async (t) => {
  const p = project(t);
  const src = pathToFileURL(path.join(p.app, 'src')).href;
  const { openAttachment } = require('../lib/hooks/attachment');
  for (const f of ['b.js', 'a.js', '.env']) fs.writeFileSync(path.join(p.app, 'src', f), 'KEY=' + AWS);
  fs.mkdirSync(path.join(p.app, 'src', 'lib'));
  assert.deepEqual(openAttachment(src, () => null), { text: ['lib' + path.sep, '.env', 'a.js', 'b.js'].join('\n'), folder: true }, 'the text OpenCode 2.6.1 builds');
  assert.deepEqual(await p.send({ uri: src }), { action: 'none' }, 'the contents are not sent, so they are not read');

  for (const make of [(f) => fs.writeFileSync(f, ''), (f) => fs.mkdirSync(f), ...(process.platform === 'win32' ? [] : [(f) => fs.symlinkSync('a.js', f)])]) {
    const f = path.join(p.app, 'src', 'backup-' + AWS + '.txt');
    make(f);
    denied(await p.send({ uri: src }), /a name in a folder attached to it contains a secret \([a-z]/);
    denied(await p.send({ uri: src + '/' }), /a name in a folder/);
    fs.rmSync(f, { recursive: true });
  }
  assert.deepEqual(await p.send({ uri: src }), { action: 'none' });

  const real = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (d, ...rest) => { if (String(d).startsWith(path.join(p.app, 'src'))) throw Object.assign(new Error('no'), { code: 'EACCES' }); return real.call(fs, d, ...rest); });
  denied(await p.send({ uri: src }), /the file or folder cannot be read/);
});

test('what zn cannot check is refused, with the reason', async (t) => {
  const p = project(t);
  for (const [uri, why] of [[p.put('a.pdf', PDF), /neither text nor an image/], [data(PDF, 'image/png'), /neither text nor an image/], [data(Buffer.concat([Buffer.from('BM key'), Buffer.alloc(20, 0xff)]), 'image/bmp'), /neither text nor an image/],
    ['media:sha256-0000', /starts with media:/], ['https://example.com/a.txt', /starts with https:/], ['DATA:text/plain,hello', /starts with data:/], ['notes.txt', /address cannot be read/], ['data:text/plain', /data address/],
    ['data:text/plain;base64,aGVsbG8', /data address/], ['data:text/plain,%zz', /data address/], [pathToFileURL(path.join(p.app, 'gone.txt')).href, /file or folder cannot be read/], [undefined, /no address/], [{ a: 1 }, /no address/],
    [p.put('big.txt', 'a line of text\n'.repeat(70000)), /over 1 MB of text/], [p.put('huge.bin', Buffer.alloc(20 * 1024 * 1024 + 1)), /larger than 20 MB/]]) {
    denied(await p.send({ uri }), why);
  }
});

test('a file on another computer is not looked up, also when a link of the project leads there', async (t) => {
  const p = project(t);
  const far = process.platform === 'win32' ? 'file://example.invalid/share/notes.txt' : 'file:///net/example.invalid/notes.txt';
  const asked = [];
  const real = {};
  for (const name of ['statSync', 'readFileSync', 'readdirSync']) {
    real[name] = fs[name];
    fs[name] = (f, ...more) => { if (/example\.invalid/.test(String(f))) asked.push(name); return real[name](f, ...more); };
  }
  try {
    denied(await p.send({ uri: far }), /another computer/);
    if (process.platform !== 'win32') {
      fs.symlinkSync('/net/example.invalid/notes.txt', path.join(p.app, 'far.txt'));
      denied(await p.send({ uri: pathToFileURL(path.join(p.app, 'far.txt')).href }), /another computer/);
    }
  } finally {
    Object.assign(fs, real);
  }
  assert.deepEqual(asked, []);
});

test('a text is read as text whatever its first bytes say, so an image signature does not hide a secret', async (t) => {
  const p = project(t);
  for (const start of ['GIF89a ', 'BM ', 'RIFFxxxxWEBP ']) denied(await p.send({ uri: data(start + 'key: ' + AWS, 'image/gif') }), /contains a secret/);
});
