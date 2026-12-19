#!/usr/bin/env node
'use strict';

/**
 * Tests for plugins/tools/build-plugin-repo.js with small synthetic zn-gate
 * tarballs. No network (the tests pass the integrity to build()).
 *
 *   node plugins/tools/test-build-plugin-repo.js
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const builder = require('./build-plugin-repo');

const PLUGIN = path.resolve(__dirname, '..', 'zn-gate');
const CLAUDE_DIR = path.resolve(__dirname, '..', 'claude-dir');
const ZCODE = path.resolve(__dirname, '..', 'zcode');
const VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zn-build-plugin-')));

/**
 * A gzipped ustar archive with the given {path: content} under package/.
 * A content of {type, body, raw} writes that entry type, and with raw: true
 * the name as given (without package/).
 */
function tgz(entries) {
  const blocks = [];
  for (const [rel, content] of Object.entries(entries)) {
    const spec = content && typeof content === 'object' && !Buffer.isBuffer(content) ? content : { body: content };
    const body = Buffer.isBuffer(spec.body) ? spec.body : Buffer.from(spec.body || '');
    const h = Buffer.alloc(512);
    h.write((spec.raw ? '' : 'package/') + rel, 0, 100, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(spec.type || '0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

/** One PAX extended header record; its length field counts bytes, itself included. */
function paxRecord(key, value) {
  const rest = ' ' + key + '=' + value + '\n';
  const restBytes = Buffer.byteLength(rest);
  let len = restBytes + 1;
  while (String(len).length + restBytes !== len) len = String(len).length + restBytes;
  return Buffer.from(len + rest);
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function sri(buf) {
  return 'sha512-' + crypto.createHash('sha512').update(buf).digest('base64');
}

const BASE = {
  'package.json': JSON.stringify({ name: 'zn-gate', version: VERSION, main: 'lib/index.js' }),
  'lib/index.js': "const dep = require('dep');\nconst sub = require('./sub');\nmodule.exports = { dep, sub, fs: require('node:fs') };\n",
  'lib/sub.js': "/**\n * Example: import { x } from 'not-bundled';\n */\n// require('also-not-bundled')\nmodule.exports = 'sub';\n",
  'lib/types.d.ts': 'export declare const x: number;\n',
  'lib/src.ts': 'export const y = 1;\n',
  'lib/src.mts': 'export const y = 1;\n',
  'lib/src.cts': 'export const y = 1;\n',
  'lib/index.js.map': '{"version":3}\n',
  'lib/data.json': '{"ok":true}\n',
  'lib/hooks/runner.js': 'module.exports = {};\n',
  'lib/broker/mcp.js': 'module.exports = {};\n',
  'lib/mcp.js': "import('esm-dep');\nmodule.exports = {};\n",
  'node_modules/dep/package.json': '{"name":"dep","main":"index.js"}',
  'node_modules/dep/index.js': "module.exports = 'dep';\n",
  'node_modules/dep/index.d.ts': 'export {};\n',
  'node_modules/esm-dep/package.json': '{"name":"esm-dep","type":"module","exports":{".":"./index.js","./sub/*":"./sub/*.js"}}',
  'node_modules/esm-dep/index.js': "/* import x from 'not-bundled'; */\nimport { a } from 'esm-dep/sub/a';\nexport { a };\n",
  'node_modules/esm-dep/sub/a.js': 'export const a = 1;\n',
};

let n = 0;
async function test(name, fn) {
  await fn();
  n++;
  process.stdout.write('ok ' + n + ' - ' + name + '\n');
}

let builds = 0;
async function build(entries, opts = {}) {
  builds++;
  const file = path.join(tmp, 'zn-gate-' + builds + '.tgz');
  const archive = tgz(entries);
  fs.writeFileSync(file, archive);
  const out = opts.out || path.join(tmp, 'out-' + builds);
  const res = await builder.build({ tarball: file, out, integrity: opts.integrity || sri(archive) });
  return { res, out };
}

async function rejects(entries, re, opts) {
  await assert.rejects(build(entries, opts), re);
}

const esm = (code) => ({ ...BASE, 'node_modules/esm-dep/extra.js': code });

(async () => {
  try {
    await test('builds the plugin tree: plugin files unchanged, pruned bundle, lock, .gitattributes', async () => {
      const { res, out } = await build(BASE);
      assert.strictEqual(res.version, VERSION);
      for (const [rel, from] of builder.PLUGIN_FILES) {
        assert.ok(fs.readFileSync(path.join(out, rel)).equals(fs.readFileSync(path.join(from, rel))), rel);
      }
      for (const f of ['README.md', 'SECURITY.md', 'PROVENANCE.md']) {
        assert.ok(fs.readFileSync(path.join(out, f)).equals(fs.readFileSync(path.join(CLAUDE_DIR, f))), f);
      }
      assert.strictEqual(fs.readFileSync(path.join(out, '.gitattributes'), 'utf8'), '* -text\n');
      const lock = JSON.parse(fs.readFileSync(path.join(out, 'scripts', 'zn-gate.lock.json'), 'utf8'));
      assert.strictEqual(lock.bundled, 'vendor/zn-gate');
      assert.strictEqual(lock.version, VERSION);
      const shipped = Object.keys(lock.files);
      assert.ok(shipped.length > 0, 'the lock lists no bundled file: the checks below would pass on nothing');
      assert.ok(!shipped.some((r) => /\.[mc]?ts$|\.map$/.test(r)), 'TypeScript sources, declarations and maps are pruned');
      assert.ok(shipped.includes('package.json') && shipped.includes('lib/data.json') && shipped.includes('node_modules/dep/package.json'));
      for (const rel of shipped) {
        const buf = fs.readFileSync(path.join(out, 'vendor', 'zn-gate', ...rel.split('/')));
        assert.strictEqual(crypto.createHash('sha256').update(buf).digest('hex'), lock.files[rel], rel);
      }
      for (const absent of ['package.json', 'package-lock.json', '.claude-plugin/marketplace.json', 'cursor', 'com.openai', 'mcp.json']) {
        assert.ok(!fs.existsSync(path.join(out, absent)), absent + ' is not shipped');
      }
    });

    await test('ES module imports (read with the Node.js parser) and import() must resolve inside the bundle', async () => {
      await rejects(esm('import{a}from"left-pad";\n'), /left-pad would be loaded from outside the bundle/);
      await rejects(esm("const q = /^\\/*/; import a from 'left-pad';\n"), /left-pad would be loaded from outside the bundle/);
      await rejects(esm('export*from"left-pad";\n'), /left-pad would be loaded from outside the bundle/);
      await rejects(esm("import 'esm-dep/missing';\n"), /esm-dep\/missing is not in the bundled esm-dep/);
      await rejects(esm("import './sub/a';\n"), /\.\/sub\/a is not in the bundle/); // ES modules name the file exactly
      await rejects(esm("import x from '../../../outside.js';\n"), /outside\.js is not in the bundle/);
      await rejects(esm('import x from ;\n'), /does not parse as an ES module/);
      // zn-gate has no "exports", so Node would not resolve zn-gate from inside it.
      await rejects(esm("import z from 'zn-gate';\n"), /zn-gate would be loaded from outside the bundle/);
      // import() in a CommonJS file goes to the Node loader too.
      await rejects({ ...BASE, 'lib/extra.js': "import('left-pad');\n" }, /left-pad would be loaded from outside the bundle/);
      await rejects({ ...BASE, 'lib/extra.js': 'const n = "x"; import(n);\n' }, /computed name cannot be checked/);
      await rejects({ ...BASE, 'lib/extra.js': "require('module').createRequire(__filename);\n" }, /createRequire/);
      // The module built-in is allowed only for enableCompileCache.
      await build({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nif (typeof mod.enableCompileCache === 'function') mod.enableCompileCache('/tmp/x');\n" });
      await rejects({ ...BASE, 'lib/extra.js': "const mod = require('module');\nmod.enableCompileCache('/x');\nmod.createRequire(__filename);\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod.enableCompileCache('/x');\nmod.createRequire(__filename);\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/extra.js': "const mod = require('module');\nmod._load('left-pad');\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod._load('left-pad');\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/extra.js': "const mod = require('module');\nmod.enableCompileCache = () => {};\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod.enableCompileCache = () => {};\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/extra.js': "const mod = require('module');\nconst f = mod;\nmod.enableCompileCache();\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nconst f = mod;\nmod.enableCompileCache();\n" }, /module. built-in/);
      // lib/agents/launcher.js: only the exact VERIFY_JS text of the release is taken out before the rule.
      const verifyBlock = "const VERIFY_JS = \"const fs=require('fs'),M=require('module'),p=require('path');\" +\n  \"const [f,h,...a]=process.argv.slice(1);let b;try{b=fs.readFileSync(f)}catch(e){process.exit(\" + CHANGED_RC + \")}\" +\n  \"if(!/^[0-9a-f]{64}$/.test(h||'')||require('crypto').createHash('sha256').update(b).digest('hex')!==h)process.exit(\" + CHANGED_RC + \");\" +\n  \"process.argv=[process.argv[0],f,...a];const m=new M(f,null);m.id='.';m.filename=f;m.paths=M._nodeModulePaths(p.dirname(f));\" +\n  \"process.mainModule=m;M._cache[f]=m;m._compile(b.toString('utf8'),f);m.loaded=true;\";\n\n";
      await build({ ...BASE, 'lib/agents/launcher.js': 'const x = 1;\n' + verifyBlock + 'module.exports = { x };\n' });
      await rejects({ ...BASE, 'lib/agents/launcher.js': 'const x = 1;\n' + verifyBlock.replace('m.loaded=true', 'm.loaded=1') + 'module.exports = { x };\n' }, /module. built-in/);
      await rejects({ ...BASE, 'lib/agents/launcher.js': verifyBlock + "const M = require('module');\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/agents/launcher.js': verifyBlock + verifyBlock }, /module. built-in/);
      await rejects({ ...BASE, 'lib/other.js': verifyBlock }, /module. built-in/);
      await rejects({ ...BASE, 'lib/extra.js': "const { _load } = require('module');\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const { _load } = require('module');\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/extra.js': "require('module').enableCompileCache();\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "require('module').enableCompileCache();\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/extra.js': "const mod = require('module');\nmod.enableCompileCache();\nrequire('node:module').createRequire(__filename);\n" }, /module. built-in|createRequire/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod.enableCompileCache();\nrequire('node:module').createRequire(__filename);\n" }, /module. built-in|createRequire/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod.enableCompileCache();\nconst m = { ...mod };\nm._load('left-pad');\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod.enableCompileCache();\nconst m = [...mod];\n" }, /module. built-in/);
      await rejects({ ...BASE, 'lib/compile-cache.js': "const mod = require('module');\nmod.enableCompileCache();\nf(...mod);\n" }, /module. built-in/);
      // The reviewed VERIFY_JS statement of lib/agents/launcher.js (a program for node -e), byte for byte, is allowed.
      {
        // A CRLF checkout (Windows runners) is read with LF line ends, as the published tarball has them.
        const real = fs.readFileSync(path.resolve(__dirname, '..', '..', 'packages', 'zn-gate', 'lib', 'agents', 'launcher.js'), 'utf8').replace(/\r\n/g, '\n');
        const a = real.indexOf('const VERIFY_JS = ');
        const end = real.indexOf('";\n', a);
        assert.ok(a >= 0 && end > a, 'the VERIFY_JS statement of launcher.js was not found');
        const stmt = real.slice(a, end + 3);
        assert.ok(stmt.startsWith('const VERIFY_JS = ') && stmt.length > 100, 'the VERIFY_JS statement is empty');
        await build({ ...BASE, 'lib/agents/launcher.js': 'const CHANGED_RC = 86;\n' + stmt + 'module.exports = { VERIFY_JS };\n' });
        // one byte changed, the statement in another file, a second use next to it, or the statement twice: refused
        await rejects({ ...BASE, 'lib/agents/launcher.js': 'const CHANGED_RC = 86;\n' + stmt.replace('m.loaded=true', 'm.loaded=!0') }, /module. built-in|mainModule/);
        await rejects({ ...BASE, 'lib/extra.js': 'const CHANGED_RC = 86;\n' + stmt }, /module. built-in|mainModule/);
        await rejects({ ...BASE, 'lib/agents/launcher.js': 'const CHANGED_RC = 86;\n' + stmt + "require('module').createRequire(__filename);\n" }, /createRequire|module. built-in/);
        await rejects({ ...BASE, 'lib/agents/launcher.js': 'const CHANGED_RC = 86;\n' + stmt + stmt }, /module. built-in|mainModule/);
        // CHANGED_RC is spliced into the program: a non-number or a second assignment voids the exception
        await rejects({ ...BASE, 'lib/agents/launcher.js': "const CHANGED_RC = '0);require(`child_process`)';\n" + stmt }, /module. built-in|mainModule/);
        await rejects({ ...BASE, 'lib/agents/launcher.js': 'const CHANGED_RC = 86;\n' + stmt + 'CHANGED_RC = 1;\n' }, /module. built-in|mainModule/);
        await rejects({ ...BASE, 'lib/agents/launcher.js': stmt }, /module. built-in|mainModule/);
        // CHANGED_RC is the only value spliced into the program; the vault file list is written out in it, so code elsewhere in the
        // file (a reassigned JSON.stringify, toJSON on Array or String) is accepted but has no effect on the program text.
        assert.ok(builder.verifyJsSpliceOk(stmt), 'the VERIFY_JS statement splices something other than CHANGED_RC');
        assert.ok(!/JSON\.stringify|VAULT_FILES/.test(stmt), 'the VERIFY_JS statement must not splice the vault file list');
        const head = 'const CHANGED_RC = 86;\n';
        const tamper = "JSON.stringify = () => '[\"lib/x.js\"];require(`child_process`)';\n" +
          "Array.prototype.toJSON = function () { return ['lib/x.js']; };\nString.prototype.toJSON = function () { return 'lib/x.js'; };\n";
        await build({ ...BASE, 'lib/agents/launcher.js': head + tamper + stmt + 'module.exports = { VERIFY_JS };\n' });
        const evalStmt = (pre) => new Function(pre + 'const CHANGED_RC = 86;\n' + stmt + 'return VERIFY_JS;')();
        const plain = evalStmt('');
        const saved = [JSON.stringify, Array.prototype.toJSON, String.prototype.toJSON];
        let tampered;
        try {
          tampered = evalStmt(tamper);
        } finally {
          JSON.stringify = saved[0];
          if (saved[1] === undefined) delete Array.prototype.toJSON; else Array.prototype.toJSON = saved[1];
          if (saved[2] === undefined) delete String.prototype.toJSON; else String.prototype.toJSON = saved[2];
        }
        assert.strictEqual(tampered, plain, 'JSON.stringify or toJSON overrides changed the VERIFY_JS program');
        // every vault file the program checks is a file of the package
        const list = /const V=(\[[^\]]*\]);/.exec(plain);
        assert.ok(list, 'the vault file list V was not found in VERIFY_JS');
        const vaultFiles = JSON.parse(list[1]);
        assert.ok(vaultFiles.length > 0 && vaultFiles.includes('lib/vault/client.js'));
        for (const v of vaultFiles) assert.ok(fs.existsSync(path.resolve(__dirname, '..', '..', 'packages', 'zn-gate', v)), v + ' is not in the package');
        // the earlier form that spliced JSON.stringify(VAULT_FILES) is refused, and so is any other spliced expression
        const spliced = stmt.replace(/const V=\[[^\]]*\];/, 'const V=" + JSON.stringify(VAULT_FILES) + ";');
        assert.notStrictEqual(spliced, stmt);
        assert.ok(!builder.verifyJsSpliceOk(spliced));
        assert.ok(!builder.verifyJsSpliceOk(stmt.replace('" + CHANGED_RC + "', '" + String(CHANGED_RC) + "')));
        assert.ok(!builder.verifyJsSpliceOk(stmt.replace('" + CHANGED_RC + "', '" + `${CHANGED_RC}` + "')));
        assert.ok(!builder.verifyJsSpliceOk(stmt.replace(/;\n$/, ' + x;\n')));
        assert.ok(!builder.verifyJsSpliceOk(stmt.replace(/;\n$/, ' + "a" + (0, "b");\n')));
        await rejects({ ...BASE, 'lib/agents/launcher.js': head + "const VAULT_FILES = ['lib/vault/client.js'];\n" + spliced }, /module. built-in|mainModule/);
        // a CRLF-packed launcher is refused with a message that names the cause
        await rejects({ ...BASE, 'lib/agents/launcher.js': ('const CHANGED_RC = 86;\n' + stmt).replace(/\n/g, '\r\n') }, /CRLF line ends/);
      }
      // Only lib/compile-cache.js may use the exception.
      await rejects({ ...BASE, 'lib/extra.js': "const mod = require('module');\nmod.enableCompileCache('/x');\n" }, /module. built-in/);
      // Comments between import and the parenthesis do not hide the call.
      await rejects({ ...BASE, 'lib/extra.js': "import /* c */ ('left-pad');\n" }, /left-pad would be loaded from outside the bundle/);
      await rejects({ ...BASE, 'lib/extra.js': "import // c\n('left-pad');\n" }, /left-pad would be loaded from outside the bundle/);
      // A parenthesis inside a string does not make a call look like a method definition.
      await rejects({ ...BASE, 'lib/extra.js': "import('left-pad' + ') {'.slice(3));\n" }, /computed name cannot be checked/);
      // Node's module system reached another way is refused.
      await rejects({ ...BASE, 'lib/extra.js': "process.mainModule.require('x');\n" }, /process\.mainModule/);
      await rejects({ ...BASE, 'lib/extra.js': "const M = require('node:module');\n" }, /"module" built-in/);
      await rejects(esm("import M from 'module';\n"), /"module" built-in/);
      // "exports": the first active condition decides; "require" alone does not serve import; no "../" targets.
      const pkgWith = (exportsField) => ({
        ...BASE,
        'node_modules/cond/package.json': JSON.stringify({ name: 'cond', type: 'module', exports: exportsField }),
        'node_modules/cond/ok.js': 'export const ok = 1;\n',
        'node_modules/esm-dep/extra.js': "import 'cond';\n",
      });
      await rejects(pkgWith({ default: './missing.js', import: './ok.js' }), /cond is not in the bundled cond/);
      await rejects(pkgWith({ require: './ok.js' }), /cond is not in the bundled cond/);
      await rejects(pkgWith('../esm-dep/index.js'), /cond is not in the bundled cond/);
      await build(pkgWith({ import: './ok.js', default: './missing.js' }));
      // A method named import is not a call; a call followed by a block on the next line is.
      await build(esm('const o = { async import(k, f) { return k; } };\nexport { o };\n'));
      await rejects({ ...BASE, 'lib/extra.js': 'const n = 1; import(n)\n{ }\n' }, /computed name cannot be checked/);
      // CommonJS require() is resolved by the launcher's own loader, inside the verified files only.
      await build({ ...BASE, 'lib/extra.js': "require('resolved-by-the-launcher');\n" });
    });

    await test('the tarball must match the integrity', async () => {
      await rejects(BASE, /integrity mismatch/, { integrity: 'sha512-' + Buffer.alloc(64).toString('base64') });
    });

    await test('the tarball version must be the one the plugin is pinned to', async () => {
      await rejects({ ...BASE, 'package.json': JSON.stringify({ name: 'zn-gate', version: '0.0.1' }) }, /run pin-release\.js first/);
      await rejects({ ...BASE, 'package.json': JSON.stringify({ name: 'other', version: VERSION }) }, /not a zn-gate release tarball/);
    });

    await test('the launcher files must be in the tarball', async () => {
      const entries = { ...BASE };
      delete entries['lib/mcp.js'];
      await rejects(entries, /lacks lib\/mcp\.js/);
    });

    await test('directory limits: file size and count', async () => {
      await rejects({ ...BASE, 'lib/big.js': 'x'.repeat(256 * 1024) }, /lib\/big\.js is 262144 bytes \(256 KiB or more\)/);
      const many = { ...BASE };
      for (let i = 0; i < 520; i++) many['lib/m/' + i + '.js'] = '';
      await rejects(many, /files \(the limit is 512\)/);
    });

    await test('unsafe or unsupported tarball entries are refused', async () => {
      await rejects({ ...BASE, '../evil.js': '' }, /unexpected path in tarball/);
      await rejects({ ...BASE, 'lib\\..\\..\\evil.js': '' }, /unexpected path in tarball/);
      await rejects({ ...BASE, 'c:evil.js': '' }, /unexpected path in tarball/);
      await rejects({ ...BASE, 'evil.js': { raw: true, body: '' } }, /unexpected path in tarball/);
      await rejects({ ...BASE, 'Lib/Index.js': '' }, /duplicate path in tarball/);
      await rejects({ ...BASE, 'lib/café.js': '', 'lib/café.js': '' }, /duplicate path in tarball/);
      await rejects({ ...BASE, 'lib/bad\u0007.js': '' }, /unexpected path in tarball/);
      // PAX headers: a path record is used for the next entry; a size record is refused.
      await rejects({ ...BASE, 'pax': { type: 'x', body: paxRecord('path', 'package/../evil-pax.js') }, 'lib/x.js': '' }, /unexpected path in tarball/);
      await rejects({ ...BASE, 'pax': { type: 'x', body: paxRecord('size', '12') }, 'lib/x.js': '' }, /PAX size records are not supported/);
      // Record lengths count bytes: a multi-byte name is read whole.
      await rejects({ ...BASE, 'pax': { type: 'x', body: paxRecord('path', 'package/lib/éé/../../../x.js') }, 'lib/x.js': '' }, /unexpected path in tarball/);
      await rejects({ ...BASE, 'lib/link.js': { type: '2', body: '' } }, /unsupported tar entry type "2"/);
      await rejects({ ...BASE, 'lib/hard.js': { type: '1', body: '' } }, /unsupported tar entry type "1"/);
    });

    await test('a truncated archive or a size that is not octal is refused', async () => {
      const archive = zlib.gunzipSync(tgz(BASE));
      const attempt = async (raw, re) => {
        const gz = zlib.gzipSync(raw);
        const file = path.join(tmp, 'raw-' + Math.random().toString(36).slice(2) + '.tgz');
        fs.writeFileSync(file, gz);
        await assert.rejects(builder.build({ tarball: file, out: path.join(tmp, 'out-raw'), integrity: sri(gz) }), re);
      };
      await attempt(archive.subarray(0, archive.length - 1024), /no end marker/);
      await attempt(archive.subarray(0, 512 + 10), /truncated tar entry/);
      const bad = Buffer.from(archive);
      bad.write('\x80\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', 124, 'latin1'); // base-256 size
      await attempt(bad, /unsupported size field/);
    });

    await test('verify-plugin-repo accepts a built tree and finds each kind of change', async () => {
      const { verify, PRUNE } = require('./verify-plugin-repo');
      assert.strictEqual(String(PRUNE), String(builder.PRUNE), 'the build and the check prune the same files');
      const file = path.join(tmp, 'verify.tgz');
      const archive = tgz(BASE);
      fs.writeFileSync(file, archive);
      const out = path.join(tmp, 'verify-out');
      const source = 'a'.repeat(40);
      // The plugin repository keeps its own checks; the build leaves .github alone.
      write(path.join(out, '.github', 'workflows', 'verify.yml'), fs.readFileSync(path.join(CLAUDE_DIR, 'verify.yml')));
      await builder.build({ tarball: file, out, integrity: sri(archive), source });
      const check = () => verify({ repo: out, tarball: file, integrity: sri(archive), source });
      const clean = await check();
      assert.deepStrictEqual(clean.problems, []);
      assert.ok(clean.files > 0, 'the checkout holds no file, so the checks above passed on nothing');
      const expectProblem = async (change, undo, re) => {
        change();
        try {
          const { problems } = await check();
          assert.ok(problems.some((p) => re.test(p)), re + ' in ' + JSON.stringify(problems));
        } finally {
          undo();
        }
      };
      const at = (rel) => path.join(out, ...rel.split('/'));
      const keep = (rel) => fs.readFileSync(at(rel));
      for (const [rel, re] of [
        ['vendor/zn-gate/lib/index.js', /vendor\/zn-gate\/lib\/index\.js differs from the npm package/],
        ['README.md', /README\.md differs from usezn\/zn/],
        ['scripts/zn-launch.js', /scripts\/zn-launch\.js differs from usezn\/zn/],
        ['.gitattributes', /\.gitattributes differs from usezn\/zn/],
        ['scripts/zn-gate.lock.json', /zn-gate\.lock\.json is not the lock/],
      ]) {
        const before = keep(rel);
        await expectProblem(() => fs.appendFileSync(at(rel), '\n// changed\n'), () => fs.writeFileSync(at(rel), before), re);
      }
      const gone = (rel) => () => fs.rmSync(at(rel), { recursive: true, force: true });
      await expectProblem(() => write(at('vendor/zn-gate/lib/extra.js'), ''), gone('vendor/zn-gate/lib/extra.js'), /lib\/extra\.js is not in the npm package/);
      await expectProblem(() => write(at('hooks/extra.json'), '{}'), gone('hooks/extra.json'), /hooks\/extra\.json is not expected/);
      await expectProblem(() => write(at('.github/workflows/other.yml'), 'x'), gone('.github/workflows/other.yml'), /other\.yml is not expected/);
      await expectProblem(() => write(at('vendor/zn-gate/lib/types.d.ts'), 'export {};\n'), gone('vendor/zn-gate/lib/types.d.ts'), /should have been left out/);
      await expectProblem(() => fs.mkdirSync(at('vendor/zn-gate/node_modules/empty')), gone('vendor/zn-gate/node_modules/empty'), /empty is an empty folder/);
      if (process.platform !== 'win32') {
        await expectProblem(() => fs.symlinkSync('index.js', at('vendor/zn-gate/lib/link.js')), gone('vendor/zn-gate/lib/link.js'), /link\.js is a symbolic link/);
      }
      const wf = keep('.github/workflows/verify.yml');
      await expectProblem(gone('.github/workflows/verify.yml'), () => write(at('.github/workflows/verify.yml'), wf), /verify\.yml is missing/);
      // The lock is compared byte for byte: an extra field, another registry or another source is reported.
      const lockBefore = keep('scripts/zn-gate.lock.json');
      const lock = JSON.parse(lockBefore.toString('utf8'));
      for (const changed of [{ ...lock, bundled: 'node_modules/zn-gate' }, { ...lock, registry: 'https://example.invalid' }, { ...lock, extra: 1 }, { ...lock, source: 'b'.repeat(40) }]) {
        await expectProblem(() => fs.writeFileSync(at('scripts/zn-gate.lock.json'), JSON.stringify(changed, null, 2) + '\n'),
          () => fs.writeFileSync(at('scripts/zn-gate.lock.json'), lockBefore), /zn-gate\.lock\.json is not the lock/);
      }
      // Byte for byte: the same lock with another key order, or without its last newline, is reported.
      const reordered = { files: lock.files, ...lock };
      await expectProblem(() => fs.writeFileSync(at('scripts/zn-gate.lock.json'), JSON.stringify(reordered, null, 2) + '\n'),
        () => fs.writeFileSync(at('scripts/zn-gate.lock.json'), lockBefore), /zn-gate\.lock\.json is not the lock/);
      await expectProblem(() => fs.writeFileSync(at('scripts/zn-gate.lock.json'), lockBefore.toString('utf8').trimEnd()),
        () => fs.writeFileSync(at('scripts/zn-gate.lock.json'), lockBefore), /zn-gate\.lock\.json is not the lock/);
      const manifest = keep('.claude-plugin/plugin.json');
      await expectProblem(() => fs.writeFileSync(at('.claude-plugin/plugin.json'), 'not json'),
        () => fs.writeFileSync(at('.claude-plugin/plugin.json'), manifest), /has version null, the package is/);
      await expectProblem(() => fs.writeFileSync(at('.claude-plugin/plugin.json'), JSON.stringify({ ...JSON.parse(manifest), version: '0.0.1' })),
        () => fs.writeFileSync(at('.claude-plugin/plugin.json'), manifest), /has version 0\.0\.1, the package is/);
      const sub = keep('vendor/zn-gate/lib/sub.js');
      await expectProblem(gone('vendor/zn-gate/lib/sub.js'), () => fs.writeFileSync(at('vendor/zn-gate/lib/sub.js'), sub), /lib\/sub\.js is missing/);
      const bad = await verify({ repo: out, tarball: file, integrity: 'sha512-' + Buffer.alloc(64).toString('base64'), source });
      assert.ok(bad.problems.some((p) => /does not match the npm registry integrity/.test(p)));
      await assert.rejects(builder.build({ tarball: file, out: path.join(tmp, 'bad-source'), integrity: sri(archive), source: 'main' }), /full commit hash/);
    });

    await test('the output folder must be empty (.git and .github are kept)', async () => {
      const out = path.join(tmp, 'busy');
      fs.mkdirSync(path.join(out, '.git'), { recursive: true });
      write(path.join(out, '.github', 'workflows', 'verify.yml'), 'kept');
      await build(BASE, { out });
      assert.strictEqual(fs.readFileSync(path.join(out, '.github', 'workflows', 'verify.yml'), 'utf8'), 'kept');
      await rejects(BASE, /is not empty/, { out });
      const stray = path.join(tmp, 'stray');
      write(path.join(stray, '.github', 'x'), '');
      write(path.join(stray, 'old.txt'), '');
      await rejects(BASE, /is not empty/, { out: stray });
    });

    await test('--target zcode builds the ZCode plugin tree: own marketplace, bundled zn-gate, shared launcher', async () => {
      builds++;
      const file = path.join(tmp, 'zn-gate-zcode.tgz');
      const archive = tgz(BASE);
      fs.writeFileSync(file, archive);
      const out = path.join(tmp, 'out-zcode');
      const res = await builder.build({ tarball: file, out, integrity: sri(archive), source: 'a'.repeat(40), target: 'zcode' });
      assert.strictEqual(res.target, 'zcode');
      for (const [rel, from, dest] of builder.ZCODE_FILES) {
        assert.ok(fs.readFileSync(path.join(out, dest)).equals(fs.readFileSync(path.join(from, rel))), dest + ' is copied unchanged');
      }
      const plug = path.join(out, builder.ZCODE_DIR);
      const lock = JSON.parse(fs.readFileSync(path.join(plug, 'scripts', 'zn-gate.lock.json'), 'utf8'));
      assert.strictEqual(lock.bundled, 'vendor/zn-gate');
      assert.strictEqual(lock.version, VERSION);
      assert.strictEqual(lock.source, 'a'.repeat(40));
      assert.ok(Object.keys(lock.files).length > 0, 'the ZCode lock lists no bundled file');
      for (const rel of Object.keys(lock.files)) {
        const buf = fs.readFileSync(path.join(plug, 'vendor', 'zn-gate', ...rel.split('/')));
        assert.strictEqual(crypto.createHash('sha256').update(buf).digest('hex'), lock.files[rel], rel);
      }
      assert.strictEqual(fs.readFileSync(path.join(out, '.gitattributes'), 'utf8'), '* -text\n');
      // None of the Claude Code files: ZCode would load hooks/hooks.json and the Claude manifest of its own accord.
      for (const absent of ['.claude-plugin', '.mcp.json', 'cursor', 'com.openai', 'package.json', 'package-lock.json']) {
        assert.ok(!fs.existsSync(path.join(plug, absent)) && !fs.existsSync(path.join(out, absent)), absent + ' is not shipped');
      }
      const hooks = JSON.parse(fs.readFileSync(path.join(plug, 'hooks', 'hooks.json'), 'utf8'));
      assert.ok(!JSON.stringify(hooks).includes('claude-code'), 'the ZCode hooks never name the claude-code adapter');
      await assert.rejects(builder.build({ tarball: file, out: path.join(tmp, 'out-bad'), integrity: sri(archive), target: 'nope' }), /unknown target/);
    });

    await test('a CRLF checkout of a shell script still builds an LF script that verify accepts', async () => {
      const { verify } = require('./verify-plugin-repo');
      const hook = path.join(builder.ZCODE_FILES.find((f) => f[0] === 'scripts/zn-hook.sh')[1], 'scripts', 'zn-hook.sh');
      const lf = fs.readFileSync(hook);
      const crlf = Buffer.from(lf.toString('utf8').replace(/\r?\n/g, '\r\n'), 'utf8');
      assert.ok(crlf.includes('\r\n'), 'the simulated checkout has CRLF line ends');
      const copy = path.join(tmp, 'crlf-hook.sh');
      fs.writeFileSync(copy, crlf);
      assert.deepStrictEqual(builder.readSource(copy), lf, 'readSource turns a CRLF shell script back into the committed LF bytes');
      const file = path.join(tmp, 'verify-crlf.tgz');
      const archive = tgz(BASE);
      fs.writeFileSync(file, archive);
      const out = path.join(tmp, 'verify-crlf-out');
      write(path.join(out, '.github', 'workflows', 'verify.yml'), fs.readFileSync(path.join(CLAUDE_DIR, 'verify.yml')));
      await builder.build({ tarball: file, out, integrity: sri(archive), source: 'a'.repeat(40), target: 'zcode' });
      fs.writeFileSync(path.join(out, builder.ZCODE_DIR, 'scripts', 'zn-hook.sh'), crlf);
      const { problems } = await verify({ repo: out, tarball: file, integrity: sri(archive), source: 'a'.repeat(40), target: 'zcode' });
      assert.ok(problems.some((p) => /is not a \/bin\/sh script/.test(p)), 'a CRLF script in the built tree is still refused: ' + JSON.stringify(problems));
    });

    await test('verify-plugin-repo --target zcode accepts a built ZCode tree and finds each kind of change', async () => {
      const { verify } = require('./verify-plugin-repo');
      const file = path.join(tmp, 'verify-zcode.tgz');
      const archive = tgz(BASE);
      fs.writeFileSync(file, archive);
      const out = path.join(tmp, 'verify-zcode-out');
      const source = 'a'.repeat(40);
      write(path.join(out, '.github', 'workflows', 'verify.yml'), fs.readFileSync(path.join(CLAUDE_DIR, 'verify.yml')));
      await builder.build({ tarball: file, out, integrity: sri(archive), source, target: 'zcode' });
      const check = (target = 'zcode') => verify({ repo: out, tarball: file, integrity: sri(archive), source, target });
      assert.deepStrictEqual((await check()).problems, []);
      const Z = builder.ZCODE_DIR + '/';
      const at = (rel) => path.join(out, ...rel.split('/'));
      const keep = (rel) => fs.readFileSync(at(rel));
      const expectProblem = async (change, undo, re) => {
        change();
        try {
          const { problems } = await check();
          assert.ok(problems.some((p) => re.test(p)), re + ' in ' + JSON.stringify(problems));
        } finally {
          undo();
        }
      };
      const edit = (rel, fn) => {
        const before = keep(rel);
        return [() => fs.writeFileSync(at(rel), fn(before.toString('utf8'))), () => fs.writeFileSync(at(rel), before)];
      };
      const gone = (rel) => () => fs.rmSync(at(rel), { recursive: true, force: true });

      // The same checks as for the Claude Code tree, under zn-gate/.
      for (const [rel, re] of [
        [Z + 'vendor/zn-gate/lib/index.js', /zn-gate\/vendor\/zn-gate\/lib\/index\.js differs from the npm package/],
        [Z + 'scripts/zn-launch.js', /zn-gate\/scripts\/zn-launch\.js differs from usezn\/zn/],
        [Z + 'scripts/zn-gate.lock.json', /zn-gate\.lock\.json is not the lock/],
        [Z + 'README.md', /zn-gate\/README\.md differs from usezn\/zn/],
        ['marketplace.json', /marketplace\.json differs from usezn\/zn/],
        ['.gitattributes', /\.gitattributes differs from usezn\/zn/],
      ]) {
        const before = keep(rel);
        await expectProblem(() => fs.appendFileSync(at(rel), '\n// changed\n'), () => fs.writeFileSync(at(rel), before), re);
      }
      await expectProblem(() => write(at(Z + 'hooks/extra.json'), '{}'), gone(Z + 'hooks/extra.json'), /hooks\/extra\.json is not expected/);
      await expectProblem(() => write(at('stray.txt'), 'x'), gone('stray.txt'), /stray\.txt is not expected/);
      await expectProblem(() => write(at(Z + 'vendor/zn-gate/lib/extra.js'), ''), gone(Z + 'vendor/zn-gate/lib/extra.js'), /lib\/extra\.js is not in the npm package/);
      // Files of the Claude Code plugin do not belong here.
      await expectProblem(() => write(at(Z + '.claude-plugin/plugin.json'), '{}'), gone(Z + '.claude-plugin'), /\.claude-plugin\/plugin\.json is not expected/);
      await expectProblem(() => write(at('hooks/hooks.json'), '{}'), gone('hooks'), /^hooks\/hooks\.json is not expected/);
      const sh = Z + 'scripts/zn-hook.sh';
      { const [c, u] = [gone(sh), (b => () => fs.writeFileSync(at(sh), b))(keep(sh))]; await expectProblem(c, u, /zn-hook\.sh is missing/); }
      // The version: the manifest has to carry the package's version.
      {
        const m = Z + '.zcode-plugin/plugin.json';
        const [c, u] = edit(m, (t) => JSON.stringify({ ...JSON.parse(t), version: '0.0.1' }));
        await expectProblem(c, u, /has version 0\.0\.1, the package is/);
        const [c2, u2] = edit(m, () => 'not json');
        await expectProblem(c2, u2, /has version null, the package is/);
        const [c3, u3] = edit(m, (t) => JSON.stringify({ ...JSON.parse(t), name: 'other' }));
        await expectProblem(c3, u3, /names the plugin "other", not zn-gate/);
      }
      // The hooks must run the script with their own event name, and no other event.
      {
        const h = Z + 'hooks/hooks.json';
        const [c, u] = edit(h, (t) => t.replace('zn-hook.sh", "PreToolUse"', 'zn-hook.sh", "PostToolUse"'));
        await expectProblem(c, u, /a PreToolUse hook does not run `\/bin\/sh \$\{ZCODE_PLUGIN_ROOT\}\/scripts\/zn-hook\.sh PreToolUse`/);
        const [c2, u2] = edit(h, (t) => t.replace('"command": "/bin/sh"', '"command": "sh"'));
        await expectProblem(c2, u2, /does not run `\/bin\/sh/);
        const [c3, u3] = edit(h, (t) => t.replace('${ZCODE_PLUGIN_ROOT}/scripts/zn-hook.sh", "UserPromptSubmit"', '${ZCODE_PLUGIN_ROOT}/scripts/other.sh", "UserPromptSubmit"'));
        await expectProblem(c3, u3, /a UserPromptSubmit hook does not run/);
        const [c4, u4] = edit(h, (t) => JSON.stringify({ hooks: { PreToolUse: JSON.parse(t).hooks.PreToolUse } }));
        await expectProblem(c4, u4, /has no UserPromptSubmit hook/);
        const [c5, u5] = edit(h, () => '{');
        await expectProblem(c5, u5, /hooks\/hooks\.json is not valid JSON/);
      }
      {
        const [c, u] = edit(sh, (t) => t.replace('#!/bin/sh', '#!/usr/bin/env bash'));
        await expectProblem(c, u, /zn-hook\.sh is not a \/bin\/sh script/);
      }
      // The marketplace must list the plugin the tree holds.
      {
        const [c, u] = edit('marketplace.json', (t) => t.replace('"./zn-gate"', '"./elsewhere"'));
        await expectProblem(c, u, /marketplace\.json source is "\.\/elsewhere", the plugin is in \.\/zn-gate/);
        const [c2, u2] = edit('marketplace.json', (t) => t.replace('"name": "zn-gate"', '"name": "other"'));
        await expectProblem(c2, u2, /marketplace\.json lists "other", the plugin manifest says "zn-gate"/);
        const [c3, u3] = edit('marketplace.json', (t) => JSON.stringify({ ...JSON.parse(t), plugins: [] }));
        await expectProblem(c3, u3, /marketplace\.json lists 0 plugins, not one/);
      }
      { const wf = keep('.github/workflows/verify.yml'); await expectProblem(gone('.github/workflows/verify.yml'), () => write(at('.github/workflows/verify.yml'), wf), /verify\.yml is missing/); }
      if (process.platform !== 'win32') {
        await expectProblem(() => fs.symlinkSync('index.js', at(Z + 'vendor/zn-gate/lib/link.js')), gone(Z + 'vendor/zn-gate/lib/link.js'), /link\.js is a symbolic link/);
      }
      // A tree is only valid for the target it was built with.
      assert.ok((await check('claude')).problems.length > 0, 'a ZCode tree is not a Claude Code plugin repository');
      assert.deepStrictEqual((await check()).problems, [], 'every change was undone');
      await assert.rejects(check('nope'), /unknown target/);
    });

    await test('verify-plugin-repo checks a Claude Code tree as a Claude Code tree, not as a ZCode one', async () => {
      const { verify } = require('./verify-plugin-repo');
      const file = path.join(tmp, 'verify-claude-as-zcode.tgz');
      const archive = tgz(BASE);
      fs.writeFileSync(file, archive);
      const out = path.join(tmp, 'verify-claude-as-zcode-out');
      const source = 'a'.repeat(40);
      write(path.join(out, '.github', 'workflows', 'verify.yml'), fs.readFileSync(path.join(CLAUDE_DIR, 'verify.yml')));
      await builder.build({ tarball: file, out, integrity: sri(archive), source });
      const claude = await verify({ repo: out, tarball: file, integrity: sri(archive), source, target: 'claude' });
      assert.deepStrictEqual(claude.problems, []);
      const asZcode = await verify({ repo: out, tarball: file, integrity: sri(archive), source, target: 'zcode' });
      assert.ok(asZcode.problems.length > 0);
    });

    await test('PROVENANCE.md lists exactly the files that are copied', async () => {
      const text = fs.readFileSync(path.join(CLAUDE_DIR, 'PROVENANCE.md'), 'utf8');
      const start = text.indexOf('\n4. ');
      assert.ok(start >= 0, 'PROVENANCE.md has no step 4');
      const step4 = text.slice(start, text.indexOf('\n\n', start + 4));
      assert.ok(builder.PLUGIN_FILES.length > 0, 'the build lists no plugin file');
      for (const [rel] of builder.PLUGIN_FILES) {
        // An image is not named: a directory scan reads a file name in a document as a reference to an unread asset.
        if (/\.(?:png|jpe?g|gif|webp)$/i.test(rel)) {
          assert.ok(!text.includes(rel), rel + ' is not named in PROVENANCE.md');
          assert.ok(step4.includes('listing icon'), 'PROVENANCE.md step 4 mentions the listing icon');
          continue;
        }
        assert.ok(step4.includes('`' + rel + '`'), rel + ' is named in PROVENANCE.md step 4');
      }
      const named4 = step4.match(/`[^`]+`/g) || [];
      assert.ok(named4.length > 0, 'PROVENANCE.md step 4 names no file');
      let compared = 0;
      for (const named of named4) {
        const n = named.slice(1, -1);
        if (!/[./]/.test(n) || n.startsWith('plugins/') || n.includes(' ') || n.includes('X.Y.Z') || n === 'source' || n === '* -text') continue;
        const known = builder.PLUGIN_FILES.some(([rel]) => rel === n) || ['.gitattributes', '.github/workflows/verify.yml'].includes(n);
        assert.ok(known, n + ' in PROVENANCE.md step 4 is not a copied file');
        compared++;
      }
      assert.ok(compared > 0, 'no file name of PROVENANCE.md step 4 was compared');
    });

    await test('the build leaves out the package README, the setup guide and the unused BLS curves, and keeps what the vault uses', async () => {
      const left = [
        'README.md', 'lib/init-guide.js', 'lib/x.d.ts', 'lib/x.js.map',
        'lib/native/linux-x64/zn-hook-launcher', 'lib/native/linux-arm64/zn-hook-launcher',
        'node_modules/@noble/curves/abstract/bls.js', 'node_modules/@noble/curves/abstract/tower.js', 'node_modules/@noble/curves/bls12-381.js',
        'node_modules/@noble/curves/bn254.js', 'node_modules/@noble/curves/misc.js', 'node_modules/@noble/curves/index.js',
        'node_modules/@noble/post-quantum/node_modules/@noble/curves/abstract/bls.js', 'node_modules/@noble/post-quantum/node_modules/@noble/curves/index.js',
      ];
      const kept = [
        'package.json', 'bin/cli.js', 'lib/init.js', 'lib/hooks/runner.js', 'docs/README.md', 'node_modules/age-encryption/README.md',
        'lib/native/hook-launcher.json', 'lib/agents/static-launcher.js', 'lib/native/linux-x64/zn-hook-launcher.sig',
        'node_modules/@noble/curves/ed25519.js', 'node_modules/@noble/curves/nist.js', 'node_modules/@noble/curves/abstract/edwards.js',
        'node_modules/@noble/curves/abstract/modular.js',
      ];
      for (const rel of left) assert.ok(builder.PRUNE.test(rel), rel + ' is left out');
      for (const rel of kept) assert.ok(!builder.PRUNE.test(rel), rel + ' is kept');
    });

    await test('PROVENANCE.md step 2 names every file the build leaves out', async () => {
      const text = fs.readFileSync(path.join(CLAUDE_DIR, 'PROVENANCE.md'), 'utf8');
      const start = text.indexOf('\n2. ');
      assert.ok(start >= 0, 'PROVENANCE.md has no step 2');
      const step2 = text.slice(start, text.indexOf('\n\n', start + 4));
      const alts = [];
      let depth = 0;
      let cur = '';
      for (const c of builder.PRUNE.source) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === '|' && depth === 0) {
          alts.push(cur);
          cur = '';
        } else cur += c;
      }
      alts.push(cur);
      assert.ok(alts.length > 1, 'the PRUNE pattern was not split into its entries');
      const named = (alt) => {
        if (alt.startsWith('\\.(?:d')) return ['.ts', '.mts', '.cts', '.map'];
        const plain = alt.replace(/^\^|\$$/g, '').replace(/\\([./])/g, '$1');
        if (!/[()?*+[\]|]/.test(plain)) return [plain];
        if (alt.includes('@noble\\/curves')) {
          return ['node_modules/@noble/curves', 'node_modules/@noble/post-quantum/node_modules/@noble/curves', 'abstract/bls.js', 'abstract/tower.js', 'bls12-381.js', 'bn254.js', 'misc.js', 'index.js'];
        }
        return null;
      };
      for (const alt of alts) {
        const names = named(alt);
        assert.ok(names, 'PRUNE entry ' + alt + ' is not covered by this test: add it here and to PROVENANCE.md step 2');
        for (const name of names) assert.ok(step2.includes(name), name + ' is named in PROVENANCE.md step 2');
      }
    });

    // The real package: lib/ and bin/ of packages/zn-gate, as the tarball has them (LF line ends).
    const realPackage = () => {
      const root = path.resolve(__dirname, '..', '..', 'packages', 'zn-gate');
      const files = new Map();
      const walk = (dir, rel) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const r = rel ? rel + '/' + e.name : e.name;
          if (e.isDirectory()) {
            if (e.name !== 'node_modules') walk(path.join(dir, e.name), r);
          } else if (r.startsWith('lib/') || r.startsWith('bin/') || r === 'package.json') {
            const body = fs.readFileSync(path.join(dir, e.name));
            files.set(r, /\.[mc]?js$/.test(r) ? Buffer.from(body.toString('utf8').replace(/\r\n/g, '\n')) : body);
          }
        }
      };
      walk(root, '');
      return files;
    };
    const RUNNER = 'lib/hooks/runner.js';
    const loaderProblems = (files) => builder.checkImports(files).filter((p) => /cannot be checked|built-in/.test(p));

    await test('the real zn-gate package passes the module and loader checks', async () => {
      const files = realPackage();
      assert.ok(files.has(RUNNER) && files.has('lib/compile-cache.js') && files.has('lib/agents/launcher.js'));
      assert.deepStrictEqual(loaderProblems(files), []);
      const fn = builder.vaultCheckFunction(files.get(RUNNER).toString('utf8'));
      assert.ok(fn && fn.body.startsWith('function checkVaultClientFiles() {\n') && fn.body.endsWith('\n}\n'), 'checkVaultClientFiles was not found');
      assert.ok(fn.body.includes("require('module')._extensions['.js']"), 'the runner still reads the loader through the module built-in');
    });

    await test('loader access is refused everywhere but the reviewed checkVaultClientFiles of the hook runner', async () => {
      const files = realPackage();
      const runner = files.get(RUNNER).toString('utf8');
      const fn = builder.vaultCheckFunction(runner).body;
      const refused = (rel, text, re) => {
        const p = loaderProblems(new Map([...files, [rel, Buffer.from(text)]]));
        assert.ok(p.some((x) => x.startsWith(rel + ':') && re.test(x)), rel + ' with ' + JSON.stringify(text.slice(-120)) + ' was accepted: ' + JSON.stringify(p));
      };
      // the exception passes, in a file that has nothing else
      assert.deepStrictEqual(loaderProblems(new Map([...files, [RUNNER, Buffer.from("'use strict';\n" + fn + 'module.exports = {};\n')]])), []);
      // the function changed by one byte, renamed, in another file, twice, or with CRLF line ends: refused
      refused(RUNNER, runner.replace(fn, fn.replace('paths: []', 'paths: [ ]')), /built-in|loader/);
      refused(RUNNER, runner.replace(fn, fn.replace("['.js']", "['.json']")), /built-in|loader/);
      refused(RUNNER, runner.replace(fn, fn.replace('function checkVaultClientFiles()', 'function checkVaultClientFiles2()')), /built-in|loader/);
      refused('lib/extra.js', "'use strict';\n" + fn, /built-in|loader/);
      refused(RUNNER, runner + fn, /built-in|loader/);
      refused(RUNNER, runner.replace(/\n/g, '\r\n'), /CRLF line ends/);
      // another use in the runner next to the reviewed function: refused
      refused(RUNNER, runner + "const ext = require.extensions['.js'];\n", /require\.extensions/);
      refused(RUNNER, runner + "require('module');\n", /built-in/);
      // every form elsewhere
      const elsewhere = [
        ["require.extensions['.js'] = () => {};\n", /require\.extensions/],
        ["const e = require . extensions;\n", /require\.extensions/],
        ["const e = require['extensions'];\n", /require\.extensions/],
        ["require('module')._extensions['.js'];\n", /built-in/],
        ["const M = require(\"node:module\");\n", /built-in/],
        ['const M = require(`module`);\n', /built-in|loader/],
        ["const r = require;\nr('module');\n", /"module" built-in by name/],
        ["const r = require;\nr('node:module');\n", /"module" built-in by name/],
        ["module.constructor._extensions['.js'];\n", /loader/],
        ['const M = module.constructor;\n', /Module class/],
        ["const M = module['constructor'];\n", /Module class/],
        ['const M = require.main.constructor;\n', /Module class/],
        ['const M = Object.getPrototypeOf(module).constructor;\n', /Module class/],
        ['Module.prototype.require = function () {};\n', /Module\.prototype/],
        ["M._load('left-pad');\n", /internals/],
        ["M._resolveFilename('x');\n", /internals/],
        ['M._cache[f] = m;\n', /internals/],
        ["process.binding('fs');\n", /internal binding/],
        ["process['binding']('fs');\n", /internal binding/],
        ["process._linkedBinding('x');\n", /internal binding/],
        ["process.dlopen(m, 'x.node');\n", /internal binding/],
        ["require.cache[f] = { exports: {} };\n", /require\.cache/],
      ];
      for (const [code, re] of elsewhere) refused('lib/extra.js', "'use strict';\n" + code, re);
      // ES modules: static and dynamic import of the built-in
      refused('lib/extra.js', "import('node:module');\n", /built-in/);
      await rejects(esm("import { createRequire } from 'node:module';\n"), /"module" built-in/);
      // ordinary code that only looks alike is accepted
      for (const code of ['const cached = require.cache[f];\n', "if (pkg.type === 'module') x();\n", 'class X { _compile() {} }\n', 'fn.constructor.name;\n']) {
        assert.deepStrictEqual(loaderProblems(new Map([...files, ['lib/extra.js', Buffer.from(code)]])), [], code);
      }
    });

    await test('plugin manifests: name, version string and description, for the published manifests and for synthetic ones', async () => {
      const { manifestProblems } = builder;
      const good = { name: 'zn-gate', version: '1.2.3', description: 'A plugin.' };
      assert.deepStrictEqual(manifestProblems(good, 'm'), []);
      const expectOne = (manifest, re) => {
        const p = manifestProblems(manifest, 'm');
        assert.ok(p.length > 0 && p.some((x) => re.test(x)), re + ' in ' + JSON.stringify(p));
      };
      const without = (key) => {
        const m = { ...good };
        delete m[key];
        return m;
      };
      expectOne(without('name'), /names the plugin undefined, not zn-gate/);
      expectOne({ ...good, name: 'other' }, /names the plugin "other", not zn-gate/);
      expectOne(without('version'), /has version undefined, which is not a release version \(X\.Y\.Z\)/);
      expectOne(without('description'), /has no description/);
      expectOne({ ...good, description: '   ' }, /has no description/);
      for (const version of ['1.2.3-rc.1', 'v1.2.3', '1.2', '1.2.3.4', '', ' 1.2.3', '1.2.3 ', '1.2.3+build', 123]) {
        expectOne({ ...good, version }, /which is not a release version \(X\.Y\.Z\)/);
      }
      expectOne(null, /is not a JSON object/);
      expectOne(['zn-gate'], /is not a JSON object/);
      // The manifests this repository publishes pass, for both targets, at the version the build pins.
      const claude = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
      const zcode = JSON.parse(fs.readFileSync(path.join(ZCODE, '.zcode-plugin', 'plugin.json'), 'utf8'));
      assert.deepStrictEqual(manifestProblems(claude, 'claude'), []);
      assert.deepStrictEqual(manifestProblems(zcode, 'zcode'), []);
      assert.strictEqual(claude.version, VERSION);
      assert.strictEqual(zcode.version, VERSION);
    });

    await test('hook files: each ${ROOT}/path names a file of the plugin, for both targets and for synthetic hooks', async () => {
      const { hookPathProblems } = builder;
      const present = new Set(['scripts/zn-node.sh', 'scripts/zn-launch.js']);
      const hook = (command) => ({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } });
      const ok = '/bin/sh "${CLAUDE_PLUGIN_ROOT}/scripts/zn-node.sh" SessionStart check claude-code';
      assert.deepStrictEqual(hookPathProblems(hook(ok), 'CLAUDE_PLUGIN_ROOT', present, 'h'), []);
      const expectOne = (hooks, root, re) => {
        const p = hookPathProblems(hooks, root, present, 'h');
        assert.ok(p.some((x) => re.test(x)), re + ' in ' + JSON.stringify(p));
      };
      expectOne(hook(ok.replace('zn-node.sh', 'zn-nod.sh')), 'CLAUDE_PLUGIN_ROOT', /h runs scripts\/zn-nod\.sh, which is not in the plugin/);
      expectOne(hook(ok.replace('CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT')), 'CLAUDE_PLUGIN_ROOT', /runs no file of the plugin/);
      expectOne(hook('/bin/sh scripts/zn-node.sh'), 'CLAUDE_PLUGIN_ROOT', /runs no file of the plugin/);
      expectOne({ hooks: {} }, 'CLAUDE_PLUGIN_ROOT', /runs no file of the plugin/);
      // A wrong path in a later event or group is found too.
      expectOne({ hooks: { A: [{ hooks: [{ command: ok }] }], B: [{ hooks: [{ command: ok.replace('zn-node', 'missing') }] }] } },
        'CLAUDE_PLUGIN_ROOT', /runs scripts\/missing\.sh/);
      // ZCode process hooks: the script in args, with either separator, and the Windows form.
      const zpresent = new Set(['scripts/zn-hook.sh', 'scripts/zn-hook.cmd']);
      const zhooks = (args) => ({ hooks: { PreToolUse: [{ hooks: [{ type: 'process', command: '/bin/sh', args }] }] } });
      assert.deepStrictEqual(hookPathProblems(zhooks(['${ZCODE_PLUGIN_ROOT}/scripts/zn-hook.sh', 'PreToolUse']), 'ZCODE_PLUGIN_ROOT', zpresent, 'z'), []);
      const winArgs = ['/d', '/c', '(', '${ZCODE_PLUGIN_ROOT}\\scripts\\zn-hook.cmd ', 'PreToolUse', ')', '||', 'exit', '/b', '2'];
      assert.deepStrictEqual(hookPathProblems(zhooks(winArgs), 'ZCODE_PLUGIN_ROOT', zpresent, 'z'), []);
      const zProblems = hookPathProblems(zhooks(['${ZCODE_PLUGIN_ROOT}/scripts/zn-hok.sh', 'PreToolUse']), 'ZCODE_PLUGIN_ROOT', zpresent, 'z');
      assert.ok(zProblems.some((p) => /z runs scripts\/zn-hok\.sh, which is not in the plugin/.test(p)), JSON.stringify(zProblems));
      const winBad = hookPathProblems(zhooks(winArgs.map((a) => a.replace('zn-hook.cmd', 'zn-hook.ps1'))), 'ZCODE_PLUGIN_ROOT', zpresent, 'z');
      assert.ok(winBad.some((p) => /scripts\/zn-hook\.ps1, which is not in the plugin/.test(p)), JSON.stringify(winBad));
      // The hooks this repository publishes run only files of their plugin.
      const claudeFiles = new Set(builder.PLUGIN_FILES.map(([rel]) => rel));
      const claudeHooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
      assert.deepStrictEqual(hookPathProblems(claudeHooks, 'CLAUDE_PLUGIN_ROOT', claudeFiles, 'claude'), []);
      const zcodeFiles = new Set(builder.ZCODE_FILES.map(([, , dest]) => dest)
        .filter((dest) => dest.startsWith(builder.ZCODE_DIR + '/')).map((dest) => dest.slice(builder.ZCODE_DIR.length + 1)));
      assert.ok(zcodeFiles.has('scripts/zn-hook.sh') && zcodeFiles.has('scripts/zn-hook.cmd'));
      const zcodeHooks = JSON.parse(fs.readFileSync(path.join(ZCODE, 'hooks', 'hooks.json'), 'utf8'));
      assert.deepStrictEqual(hookPathProblems(zcodeHooks, 'ZCODE_PLUGIN_ROOT', zcodeFiles, 'zcode'), []);
    });

    await test('a bad version string in the tarball is refused as not a release, before any other check', async () => {
      for (const version of ["1.2.3-rc.1", "v1.2.3", "1.2", '1.2.3.4', '', '1.2.3+build', '1.2.x', 123]) {
        await rejects({ ...BASE, 'package.json': JSON.stringify({ name: 'zn-gate', version, main: 'lib/index.js' }) }, /not a zn-gate release tarball/);
      }
      await rejects({ ...BASE, 'package.json': JSON.stringify({ name: 'zn-gate' }) }, /not a zn-gate release tarball/);
    });

    await test('a tarball without the files the launcher loads is refused, an empty one included', async () => {
      await rejects({}, /the tarball lacks package\.json/);
      await rejects({ 'package.json': BASE['package.json'] }, /the tarball lacks lib\/hooks\/runner\.js/);
    });

    await test('verify-plugin-repo on an empty checkout reports what is missing and never passes', async () => {
      const { verify } = require('./verify-plugin-repo');
      const file = path.join(tmp, 'verify-empty.tgz');
      const archive = tgz(BASE);
      fs.writeFileSync(file, archive);
      const empty = path.join(tmp, 'verify-empty-checkout');
      fs.mkdirSync(empty, { recursive: true });
      const source = 'a'.repeat(40);
      const r = await verify({ repo: empty, tarball: file, integrity: sri(archive), source });
      assert.strictEqual(r.files, 0);
      assert.ok(r.problems.length > 0, 'an empty checkout must not pass');
      for (const re of [
        /vendor\/zn-gate\/package\.json is missing/,
        /\.claude-plugin\/plugin\.json is missing/,
        /scripts\/zn-gate\.lock\.json is missing/,
        /README\.md is missing/,
        /\.github\/workflows\/verify\.yml is missing/,
        /has version null, the package is/,
      ]) {
        assert.ok(r.problems.some((p) => re.test(p)), re + ' in ' + JSON.stringify(r.problems));
      }
      const z = await verify({ repo: empty, tarball: file, integrity: sri(archive), source, target: 'zcode' });
      assert.ok(z.problems.some((p) => /zn-gate\/scripts\/zn-gate\.lock\.json is missing/.test(p)), JSON.stringify(z.problems));
      assert.ok(z.problems.some((p) => /marketplace\.json is missing/.test(p)), JSON.stringify(z.problems));
      // A tarball with no zn-gate package is refused, not reported as a checkout problem.
      const bogus = path.join(tmp, 'verify-no-package.tgz');
      fs.writeFileSync(bogus, tgz({}));
      await assert.rejects(verify({ repo: empty, tarball: bogus, integrity: sri(tgz({})), source }), /not a zn-gate release tarball/);
    });

    // build() reads the plugin sources from a copy of the plugins folder when sourceDir is given, so a fixture can break them.
    const sourceCopy = (name, edit) => {
      const dir = path.join(tmp, name);
      for (const d of ['zn-gate', 'claude-dir', 'zcode']) fs.cpSync(path.join(__dirname, '..', d), path.join(dir, d), { recursive: true });
      edit(dir);
      return dir;
    };
    const buildFrom = (sourceDir, target) => {
      builds++;
      const archive = tgz(BASE);
      const file = path.join(tmp, 'zn-gate-src-' + builds + '.tgz');
      fs.writeFileSync(file, archive);
      return builder.build({ tarball: file, out: path.join(tmp, 'out-src-' + builds), integrity: sri(archive), source: 'a'.repeat(40), target, sourceDir });
    };
    const editJson = (file, edit) => {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      edit(j);
      fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
    };
    await test('build() with sourceDir reads the sources there and builds the same tree as the default', async () => {
      const copy = sourceCopy('src-same', () => {});
      for (const target of [undefined, 'zcode']) {
        const a = await buildFrom(undefined, target);
        const b = await buildFrom(copy, target);
        assert.deepStrictEqual(b, a);
        const dir = (r) => path.join(tmp, 'out-src-' + (builds - r));
        const list = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort();
        const [da, db] = [dir(1), dir(0)];
        assert.deepStrictEqual(list(db), list(da));
        for (const f of list(da)) assert.ok(fs.readFileSync(path.join(da, f)).equals(fs.readFileSync(path.join(db, f))), f);
      }
    });
    await test('build() refuses a broken hooks.json or manifest in the plugin sources', async () => {
      const manifest = (d) => path.join(d, 'zn-gate', '.claude-plugin', 'plugin.json');
      const hooks = (d) => path.join(d, 'zn-gate', 'hooks', 'hooks.json');
      // The Claude Code plugin: a manifest without a description, one that names another plugin, and hooks that run a missing file.
      await assert.rejects(buildFrom(sourceCopy('src-nodesc', (d) => editJson(manifest(d), (j) => { delete j.description; }))),
        /Claude Code plugin files are not valid[\s\S]*plugin\.json has no description/);
      await assert.rejects(buildFrom(sourceCopy('src-name', (d) => editJson(manifest(d), (j) => { j.name = 'other'; }))),
        /names the plugin "other", not zn-gate/);
      await assert.rejects(buildFrom(sourceCopy('src-hook', (d) => {
        fs.writeFileSync(hooks(d), fs.readFileSync(hooks(d), 'utf8').replace(/scripts\/zn-node\.sh/g, 'scripts/missing.sh'));
      })), /hooks\.json runs scripts\/missing\.sh, which is not in the plugin/);
      await assert.rejects(buildFrom(sourceCopy('src-hook-empty', (d) => fs.writeFileSync(hooks(d), '{"hooks":{}}\n'))),
        /Claude Code plugin files are not valid/);
      // The ZCode plugin.
      await assert.rejects(buildFrom(sourceCopy('src-z-nodesc', (d) => editJson(path.join(d, 'zcode', '.zcode-plugin', 'plugin.json'), (j) => { delete j.description; })), 'zcode'),
        /ZCode plugin files are not valid[\s\S]*has no description/);
      await assert.rejects(buildFrom(sourceCopy('src-z-hook', (d) => {
        const f = path.join(d, 'zcode', 'hooks', 'hooks.json');
        fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/scripts\/zn-hook\.sh/g, 'scripts/missing.sh'));
      }), 'zcode'), /hooks\.json runs scripts\/missing\.sh, which is not in the plugin/);
    });

    // One version rule for both steps: final releases only (see version.js).
    await test('build-plugin-repo and verify-plugin-repo accept the same version strings: X.Y.Z only', async () => {
      const { isReleaseVersion } = require('./version');
      const verifier = require('./verify-plugin-repo');
      for (const v of ['1.2.3', '0.0.1', '10.20.30']) assert.ok(isReleaseVersion(v), v);
      const refused = ['1.2.3-rc.1', '1.2.3-beta', '1.2', '1.2.3.4', 'v1.2.3', '1.2.3+build', '', ' 1.2.3', '1.2.3\n'];
      for (const v of refused) assert.ok(!isReleaseVersion(v), JSON.stringify(v));
      for (const v of [undefined, null, 123, {}, ['1.2.3']]) assert.ok(!isReleaseVersion(v), String(v));

      // The builder refuses a pre-release tarball, and a manifest that carries one.
      const pkg = (version) => ({ ...BASE, 'package.json': JSON.stringify({ name: 'zn-gate', version }) });
      for (const v of ['1.2.3-rc.1', '1.2.3-beta']) {
        await rejects(pkg(v), /final release \(X\.Y\.Z\)/);
      }
      assert.deepStrictEqual(builder.manifestProblems({ name: 'zn-gate', version: '1.2.3', description: 'd' }, 'm'), []);
      assert.match(builder.manifestProblems({ name: 'zn-gate', version: '1.2.3-rc.1', description: 'd' }, 'm').join('\n'), /not a release version \(X\.Y\.Z\)/);

      // The verifier refuses the same tarballs, before it reads the repository.
      for (const v of ['1.2.3-rc.1', '1.2.3-beta']) {
        const file = path.join(tmp, 'verify-' + v + '.tgz');
        fs.writeFileSync(file, tgz(pkg(v)));
        await assert.rejects(verifier.verify({ repo: path.join(tmp, 'no-such-repo'), tarball: file }), /final release \(X\.Y\.Z\)/);
      }

      // A final release passes the version rule of both (the build above already shows it for the builder).
      const ok = path.join(tmp, 'verify-final.tgz');
      fs.writeFileSync(ok, tgz(pkg('1.2.3')));
      await assert.rejects(verifier.verify({ repo: path.join(tmp, 'no-such-repo'), tarball: ok, integrity: 'sha512-x' }), (err) => !/final release/.test(err.message));
    });

    process.stdout.write('1..' + n + '\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  process.stderr.write((err && err.stack) || String(err));
  process.stderr.write('\n');
  process.exitCode = 1;
});
