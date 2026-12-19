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
      assert.deepStrictEqual((await check()).problems, []);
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

    // B-12803: cases the mutation check showed no test noticed (see the mutation table in the pull request).
    {
      const SOURCE = 'a'.repeat(40);
      const Z = builder.ZCODE_DIR + '/';
      const buildOut = async (name, target, source = SOURCE) => {
        const file = path.join(tmp, name + '.tgz');
        const archive = tgz(BASE);
        fs.writeFileSync(file, archive);
        const out = path.join(tmp, name);
        write(path.join(out, '.github', 'workflows', 'verify.yml'), fs.readFileSync(path.join(CLAUDE_DIR, 'verify.yml')));
        await builder.build({ tarball: file, out, integrity: sri(archive), source, target });
        return { file, out, archive };
      };
      const checkTree = (t, target, source = SOURCE) => require('./verify-plugin-repo').verify({
        repo: t.out, tarball: t.file, integrity: sri(t.archive), source, target,
      });

      await test('verify-plugin-repo refuses a tarball that is not a zn-gate release or has unsafe paths', async () => {
        const { verify } = require('./verify-plugin-repo');
        const out = path.join(tmp, 'refuse-out');
        let n = 0;
        const refused = async (entries, re) => {
          const file = path.join(tmp, 'refused-' + ++n + '.tgz');
          fs.writeFileSync(file, tgz(entries));
          await assert.rejects(verify({ repo: out, tarball: file, integrity: 'sha512-' + Buffer.alloc(64).toString('base64'), source: SOURCE }), re);
        };
        await refused({ ...BASE, 'package.json': JSON.stringify({ name: 'other', version: VERSION }) }, /not a zn-gate release tarball/);
        await refused({ ...BASE, 'package.json': JSON.stringify({ name: 'zn-gate', version: '1.2.3-rc.1' }) }, /not a zn-gate release tarball/);
        await refused({ ...BASE, 'package.json': JSON.stringify({ name: 'zn-gate', version: '1.2' }) }, /not a zn-gate release tarball/);
        await refused({ ...BASE, 'evil/index.js': { raw: true, body: 'x' } }, /unexpected path in tarball: "evil\/index\.js"/);
        await refused({ ...BASE, 'LIB/index.js': 'x' }, /duplicate path in tarball: LIB\/index\.js/);
      });

      await test('verify-plugin-repo reports a special file in the checkout and ignores the .git folder', async () => {
        const t = await buildOut('special-out');
        assert.deepStrictEqual((await checkTree(t)).problems, [], 'a built tree passes');
        write(path.join(t.out, '.git', 'HEAD'), 'ref: refs/heads/next\n');
        assert.deepStrictEqual((await checkTree(t)).problems, [], 'the .git folder of a checkout is not part of the plugin');
        if (process.platform !== 'win32') {
          require('child_process').execFileSync('mkfifo', [path.join(t.out, 'vendor', 'zn-gate', 'lib', 'pipe')]);
          const { problems } = await checkTree(t);
          assert.ok(problems.some((p) => /vendor\/zn-gate\/lib\/pipe is not a regular file/.test(p)), JSON.stringify(problems));
        }
      });

      await test('verify-plugin-repo compares the manifest version by the whole version, not the major one', async () => {
        const t = await buildOut('drift-out');
        const manifest = path.join(t.out, '.claude-plugin', 'plugin.json');
        const text = fs.readFileSync(manifest, 'utf8');
        const v = JSON.parse(text).version;
        const bumped = v.replace(/(\d+)$/, (d) => String(Number(d) + 1));
        fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(text), version: bumped }));
        const { problems } = await checkTree(t);
        assert.ok(problems.some((p) => new RegExp('\\.claude-plugin/plugin\\.json has version ' + bumped + ', the package is ' + v).test(p)), JSON.stringify(problems));
      });

      await test('verify-plugin-repo applies the size and file-count limits to the plugin files, not to .github', async () => {
        const t = await buildOut('limits-out');
        write(path.join(t.out, 'scripts', 'big.txt'), 'x'.repeat(256 * 1024));
        const big = await checkTree(t);
        assert.ok(big.problems.some((p) => /scripts\/big\.txt is \d+ bytes \(256 KiB or more\)/.test(p)), JSON.stringify(big.problems));
        fs.rmSync(path.join(t.out, 'scripts', 'big.txt'));
        // The limit is 512 files (build-plugin-repo.js MAX_FILES). Fill it with plugin files, add a .github file: no limit problem.
        const total = (await checkTree(t)).files;
        for (let i = 0; i < 512 - (total - 1); i++) write(path.join(t.out, 'junk', 'f' + i + '.txt'), '');
        write(path.join(t.out, '.github', 'workflows', 'more.yml'), 'x');
        const atLimit = await checkTree(t);
        assert.ok(!atLimit.problems.some((p) => /the limit is 512/.test(p)), 'the folder is at the limit, not over it: ' + JSON.stringify(atLimit.problems.filter((p) => /limit/.test(p))));
        write(path.join(t.out, 'junk', 'over.txt'), '');
        const over = await checkTree(t);
        assert.ok(over.problems.some((p) => /513 files \(the limit is 512\)/.test(p)), 'one plugin file more is over the limit');
      });

      await test('verify-plugin-repo --target zcode refuses a hook path, an extra event and a marketplace with two plugins', async () => {
        const z = await buildOut('zcode-edge-out', 'zcode');
        const checkZ = () => checkTree(z, 'zcode');
        assert.deepStrictEqual((await checkZ()).problems, [], 'a built ZCode tree passes');
        const edit = (rel, fn) => {
          const f = path.join(z.out, ...rel.split('/'));
          const before = fs.readFileSync(f);
          fs.writeFileSync(f, fn(before.toString('utf8')));
          return () => fs.writeFileSync(f, before);
        };
        let undo = edit(Z + 'hooks/hooks.json', (t) => t.split('${ZCODE_PLUGIN_ROOT}/scripts/zn-hook.sh').join('/evil/scripts/zn-hook.sh'));
        let problems = (await checkZ()).problems;
        undo();
        assert.ok(problems.some((p) => /hooks\/hooks\.json: a \w+ hook does not run/.test(p)), 'a hook script outside the plugin: ' + JSON.stringify(problems));

        undo = edit(Z + 'hooks/hooks.json', (t) => {
          const j = JSON.parse(t);
          j.hooks.SessionStart = [{ hooks: [{ type: 'process', command: '/bin/sh', args: ['${ZCODE_PLUGIN_ROOT}/scripts/zn-hook.sh', 'SessionStart'] }] }];
          return JSON.stringify(j, null, 2);
        });
        problems = (await checkZ()).problems;
        undo();
        assert.ok(problems.some((p) => /hooks\/hooks\.json has a hook for SessionStart, which the plugin does not use/.test(p)), JSON.stringify(problems));

        undo = edit('marketplace.json', (t) => {
          const j = JSON.parse(t);
          j.plugins.push({ name: 'other', source: './other' });
          return JSON.stringify(j, null, 2);
        });
        problems = (await checkZ()).problems;
        undo();
        assert.ok(problems.some((p) => /marketplace\.json lists 2 plugins, not one/.test(p)), JSON.stringify(problems));
        assert.deepStrictEqual((await checkZ()).problems, [], 'every change was undone');
      });

      await test('the verify command prints OK for a clean tree and exits 1 with the problems otherwise; bad arguments print the usage', async () => {
        const CLI = path.join(__dirname, 'verify-plugin-repo.js');
        const PIN = path.join(__dirname, 'pin-release.js');
        const stub = path.join(tmp, 'registry-stub.js');
        // The command looks the tarball up in the npm registry; the stub answers with the tarball's own integrity.
        fs.writeFileSync(stub, 'const pin = require(' + JSON.stringify(PIN) + ');\n' +
          'pin.get = async () => Buffer.from(JSON.stringify({ name: "zn-gate", version: process.env.STUB_VERSION, dist: { integrity: process.env.STUB_INTEGRITY } }));\n');
        const head = require('child_process').execFileSync('git', ['-C', path.resolve(__dirname, '..', '..'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        const t = await buildOut('cli-out', undefined, head);
        const cli = (args) => require('child_process').spawnSync(process.execPath, ['--require', stub, CLI, ...args], {
          encoding: 'utf8',
          env: { ...process.env, STUB_VERSION: VERSION, STUB_INTEGRITY: sri(t.archive) },
        });
        const usage = 'usage: verify-plugin-repo.js --repo <dir> --tarball <tgz> [--target claude|zcode]';

        const clean = cli(['--repo', t.out, '--tarball', t.file]);
        assert.strictEqual(clean.status, 0, clean.stderr);
        assert.match(clean.stdout, /^verify-plugin-repo: OK, zn-gate \d+\.\d+\.\d+ from usezn\/zn at [0-9a-f]{40}, \d+ files\n$/, clean.stdout);

        const readme = path.join(t.out, 'README.md');
        const before = fs.readFileSync(readme);
        fs.appendFileSync(readme, '\n// changed\n');
        const changed = cli(['--repo', t.out, '--tarball', t.file]);
        fs.writeFileSync(readme, before);
        assert.strictEqual(changed.status, 1);
        assert.ok(changed.stderr.includes('verify-plugin-repo: '), changed.stderr);
        assert.ok(changed.stderr.includes('problem(s) with zn-gate'), changed.stderr);
        assert.ok(changed.stderr.includes('README.md differs from usezn/zn at ' + head), changed.stderr);
        assert.strictEqual(changed.stdout, '');

        for (const args of [
          ['--repo', t.out, '--tarball', t.file, '--target'],
          ['--foo', 'x', '--repo', t.out, '--tarball', t.file],
          ['--repo', t.out],
        ]) {
          const r = cli(args);
          assert.strictEqual(r.status, 1, JSON.stringify(args));
          assert.ok(r.stderr.includes(usage), JSON.stringify(args) + ' -> ' + r.stderr);
        }
      });
    }

    await test('PROVENANCE.md lists exactly the files that are copied', async () => {
      const text = fs.readFileSync(path.join(CLAUDE_DIR, 'PROVENANCE.md'), 'utf8');
      const start = text.indexOf('\n4. ');
      const step4 = text.slice(start, text.indexOf('\n\n', start + 4));
      for (const [rel] of builder.PLUGIN_FILES) {
        // An image is not named: a directory scan reads a file name in a document as a reference to an unread asset.
        if (/\.(?:png|jpe?g|gif|webp)$/i.test(rel)) {
          assert.ok(!text.includes(rel), rel + ' is not named in PROVENANCE.md');
          assert.ok(step4.includes('listing icon'), 'PROVENANCE.md step 4 mentions the listing icon');
          continue;
        }
        assert.ok(step4.includes('`' + rel + '`'), rel + ' is named in PROVENANCE.md step 4');
      }
      for (const named of step4.match(/`[^`]+`/g) || []) {
        const n = named.slice(1, -1);
        if (!/[./]/.test(n) || n.startsWith('plugins/') || n.includes(' ') || n.includes('X.Y.Z') || n === 'source' || n === '* -text') continue;
        const known = builder.PLUGIN_FILES.some(([rel]) => rel === n) || ['.gitattributes', '.github/workflows/verify.yml'].includes(n);
        assert.ok(known, n + ' in PROVENANCE.md step 4 is not a copied file');
      }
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

    process.stdout.write('1..' + n + '\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  process.stderr.write((err && err.stack) || String(err));
  process.stderr.write('\n');
  process.exitCode = 1;
});
