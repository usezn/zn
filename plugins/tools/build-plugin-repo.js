#!/usr/bin/env node
'use strict';

/**
 * Build the tree of the Claude Code plugin repository (usezn/zn-gate-plugin)
 * from this monorepo and a published zn-gate tarball.
 *
 *   node plugins/tools/build-plugin-repo.js --tarball <zn-gate-X.Y.Z.tgz> --out <dir> [--source <commit>] [--source-dir <plugins-dir>]
 *
 * The plugin repository is never edited by hand: the release workflow runs
 * this script and opens a pull request with its output, which is checked
 * again, independently, before it is merged: every bundled file against the
 * npm tarball, the tarball's provenance attestation, and every other file
 * against this repository at the release tag.
 *
 * These checks catch a build that ships the wrong files and code that would
 * load modules from outside the plugin. They are not a defence against a
 * malicious zn-gate release: code in the package can use Node's built-in
 * modules directly.
 *
 * 1. The tarball must match the sha512 integrity that the npm registry lists
 *    for zn-gate@X.Y.Z, and the release the plugin is pinned to
 *    (plugins/zn-gate/scripts/zn-gate.lock.json).
 * 2. zn-gate is written to vendor/zn-gate without TypeScript sources, type
 *    declarations and source maps, so the plugin stays well under the
 *    directory's file limit. The prebuilt static hook launchers
 *    lib/native/linux-x64/zn-hook-launcher and
 *    lib/native/linux-arm64/zn-hook-launcher are left out too: only
 *    `zn-gate install` copies them, and the plugins' hooks start
 *    scripts/zn-launch.js with Node (Claude Code through
 *    scripts/zn-node.sh, ZCode through scripts/zn-hook.sh or
 *    zn-hook.cmd), never these binaries. They would also fail the size
 *    check of step 6 (418488 and 366056 bytes in 1.18.0, over the
 *    256 KiB allowed for a file that is not an image). Every bundled file is the exact bytes from the
 *    tarball.
 * 3. ES modules are resolved by Node from disk, outside the launcher's
 *    verified loader (require() calls are resolved by the launcher, only to
 *    verified files). So every static import of every ES module, read with
 *    Node's own parser, and every import() in any bundled file must name a
 *    module inside the bundle or a Node.js built-in. A name that is not
 *    bundled would be looked up in parent node_modules folders the plugin
 *    does not control. Code that reaches Node's module system another way
 *    cannot be checked and is refused: import() with a computed name,
 *    createRequire, import.meta.resolve, process.mainModule, the "module"
 *    built-in, and the loader reached without it (require.extensions, the
 *    loader table, the Module class, internal bindings: LOADER_ACCESS). The
 *    reviewed exceptions are pinned by hash, each to one place.
 * 4. The plugin files are copied unchanged: the shared ones from
 *    plugins/zn-gate, the README, SECURITY and PROVENANCE files of the plugin
 *    repository from plugins/claude-dir. scripts/zn-gate.lock.json lists the
 *    bundled files with their SHA-256 and "bundled": "vendor/zn-gate", so the
 *    launcher uses only them, and "source", the commit of this repository it
 *    was built from (the current commit unless --source names it), which the
 *    plugin repository's checks compare against.
 * 5. .gitattributes turns off line-ending conversion: Git for Windows would
 *    otherwise rewrite the bundled files on clone and every check would fail.
 * 6. The directory's limits are checked: at most 512 files, no file other
 *    than an image of 256 KiB or more, none of 5 MiB or more, no links.
 *
 * Everything is computed before anything is written. No dependencies.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync, execFileSync } = require('child_process');
const { builtinModules } = require('module');
const { get, tarEntries } = require('./pin-release');
const { isReleaseVersion } = require('./version');

const REGISTRY = 'https://registry.npmjs.org';
const PLUGINS_ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.resolve(__dirname, '..', 'zn-gate');
const CLAUDE_DIR = path.resolve(__dirname, '..', 'claude-dir');
const BUNDLED_DIR = 'vendor/zn-gate';
// Copied byte for byte. Nothing else of the monorepo plugin (Cursor, Codex
// and Agent Plugins manifests, npm files, its README) is shipped.
const PLUGIN_FILES = [
  ['.claude-plugin/plugin.json', PLUGIN],
  ['hooks/hooks.json', PLUGIN],
  ['icon.png', PLUGIN],
  ['LICENSE', PLUGIN],
  ['scripts/zn-launch.js', PLUGIN],
  ['scripts/zn-node.sh', PLUGIN],
  ['skills/zn-secrets/SKILL.md', PLUGIN],
  ['README.md', CLAUDE_DIR],
  ['SECURITY.md', CLAUDE_DIR],
  ['PROVENANCE.md', CLAUDE_DIR],
];
// The ZCode plugin (a separate tree: ZCode loads hooks/hooks.json of the plugin root whatever the manifest says, and
// the Claude Code hooks of plugins/zn-gate are not its hooks). It has its own marketplace.json at the root and the
// plugin in zn-gate/, with the same bundled zn-gate and the same launcher and lock as the Claude Code plugin.
const ZCODE = path.resolve(__dirname, '..', 'zcode');
const ZCODE_DIR = 'zn-gate';
const ZCODE_FILES = [
  ['marketplace.json', ZCODE, 'marketplace.json'],
  ['.zcode-plugin/plugin.json', ZCODE, ZCODE_DIR + '/.zcode-plugin/plugin.json'],
  ['hooks/hooks.json', ZCODE, ZCODE_DIR + '/hooks/hooks.json'],
  ['scripts/zn-hook.sh', ZCODE, ZCODE_DIR + '/scripts/zn-hook.sh'],
  ['scripts/zn-hook.ps1', ZCODE, ZCODE_DIR + '/scripts/zn-hook.ps1'],
  ['scripts/zn-hook.cmd', ZCODE, ZCODE_DIR + '/scripts/zn-hook.cmd'],
  ['README.md', ZCODE, ZCODE_DIR + '/README.md'],
  ['scripts/zn-launch.js', PLUGIN, ZCODE_DIR + '/scripts/zn-launch.js'],
  ['icon.png', PLUGIN, ZCODE_DIR + '/icon.png'],
  ['LICENSE', PLUGIN, ZCODE_DIR + '/LICENSE'],
];
const GITATTRIBUTES = '* -text\n';

/** A source folder of the constants above, moved under sourceDir (a copy of the plugins folder) when one is given. */
function under(sourceDir, from) {
  return sourceDir ? path.join(path.resolve(sourceDir), path.relative(PLUGINS_ROOT, from)) : from;
}
// Left out of vendor/zn-gate: TypeScript sources, declarations and source maps, and what the hooks and the local MCP server
// never load. The import check below refuses a build in which a kept ES module imports a file listed here; it does not look at `require` calls
// (`bin/cli.js` and `lib/uninstall.js` require `lib/init-guide.js`, which only the command line runs), so a new entry needs a manual check.
//   README.md          documentation of the package, not code
//   lib/init-guide.js  the setup guide of the zn-gate command line (`zn-gate init`), which the plugin never runs
//   @noble/curves      its BLS and BN254 pairing curves and the index and misc entry points that import them; zn-gate
//                      and age-encryption use only the ed25519 and nist modules (also under @noble/post-quantum)
const PRUNE = /\.(?:d\.[mc]?ts|[mc]?ts|map)$|^README\.md$|^lib\/init-guide\.js$|^lib\/native\/linux-x64\/zn-hook-launcher$|^lib\/native\/linux-arm64\/zn-hook-launcher$|^node_modules\/(?:@noble\/post-quantum\/node_modules\/)?@noble\/curves\/(?:abstract\/(?:bls|tower)|bls12-381|bn254|misc|index)\.js$/;
const MAX_FILES = 512;
const MAX_TEXT_BYTES = 256 * 1024;
const MAX_BYTES = 5 * 1024 * 1024;
const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, 'node:' + m]));

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Refuse names that could leave the output folder or collide on Windows and macOS. */
function checkName(rel, seen) {
  if (!rel || /[\\:\0-\x1f]/.test(rel) || rel.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error('unexpected path in tarball: ' + JSON.stringify(rel));
  }
  const key = rel.normalize('NFC').toLowerCase();
  if (seen.has(key)) throw new Error('duplicate path in tarball: ' + rel);
  seen.add(key);
}

/** The bundled files: tarball paths without "package/", TypeScript sources, declarations and source maps removed. */
function bundleFiles(tgz) {
  const files = new Map();
  const seen = new Set();
  for (const e of tarEntries(zlib.gunzipSync(tgz))) {
    if (!e.name.startsWith('package/')) throw new Error('unexpected path in tarball: ' + JSON.stringify(e.name));
    const rel = e.name.slice('package/'.length);
    checkName(rel, seen);
    if (PRUNE.test(rel)) continue;
    files.set(rel, e.body);
  }
  for (const need of ['package.json', 'lib/hooks/runner.js', 'lib/broker/mcp.js', 'lib/mcp.js']) {
    if (!files.has(need)) throw new Error('the tarball lacks ' + need + ', which the launcher loads');
  }
  return files;
}

/* ------------------------- import resolution ------------------------- */

function pkgJson(files, dir) {
  const buf = files.get((dir ? dir + '/' : '') + 'package.json');
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (_) {
    return null;
  }
}

/** True when Node loads the bundled file as an ES module. */
function isEsm(files, rel) {
  if (rel.endsWith('.mjs')) return true;
  if (!rel.endsWith('.js')) return false;
  let dir = path.posix.dirname(rel);
  for (;;) {
    const pkg = pkgJson(files, dir === '.' ? '' : dir);
    if (pkg) return pkg.type === 'module';
    if (dir === '.') return false;
    dir = path.posix.dirname(dir);
  }
}

/**
 * The static import and export-from specifiers of each ES module, read with
 * Node's own parser (vm.SourceTextModule, in a child process). A module that
 * does not parse is reported.
 */
function esmRequests(sources) {
  const code = [
    "const vm = require('vm');",
    "const src = JSON.parse(require('fs').readFileSync(0, 'utf8'));",
    'const out = {};',
    'for (const [rel, text] of Object.entries(src)) {',
    '  try {',
    '    const m = new vm.SourceTextModule(text, { identifier: rel });',
    '    // moduleRequests on newer Node.js; dependencySpecifiers before it.',
    '    out[rel] = m.moduleRequests ? m.moduleRequests.map((r) => r.specifier) : [...m.dependencySpecifiers];',
    '  }',
    "  catch (err) { out[rel] = { error: String(err && err.message) }; }",
    '}',
    'process.stdout.write(JSON.stringify(out));',
  ].join('\n');
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', '-e', code], {
    input: JSON.stringify(sources),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error('could not parse the bundled ES modules: ' + (r.stderr || r.error));
  return JSON.parse(r.stdout);
}

// The word import, not as a property (obj.import) or part of a name.
const IMPORT_WORD = /(?<![.\w$])import\b/g;
const LITERAL_ARG = /^\s*(['"])([^'"\n]+)\1\s*\)/;
const UNCHECKABLE = /\bcreateRequire\b|\bimport\.meta\.resolve\b|\bprocess\.mainModule\b|\brequire\s*\(\s*(['"])(?:node:)?module\1/;
// The one file of the package that may use the exception below.
const COMPILE_CACHE_FILE = /^lib\/compile-cache\.js$/;
const MODULE_REQUIRE = /\brequire\s*\(\s*(['"])(?:node:)?module\1\s*\)/g;
const MODULE_DECL = /(?<![.\w$])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"])(?:node:)?module\2\s*\)\s*;/;
const ENABLE_COMPILE_CACHE_MEMBER = /^\s*\.\s*enableCompileCache(?![\w$])(?!\s*=(?!=))/;

/**
 * For lib/compile-cache.js only: the text with one narrow use of the "module" built-in taken out: a single
 * "const NAME = require('module');" where NAME is used at least once and
 * every use is "NAME.enableCompileCache" (read or called, never assigned).
 * That member only turns on V8's compile cache; it loads nothing. Any other
 * use, such as createRequire, Module._load or passing the module around, is
 * left in place for the UNCHECKABLE rule to refuse.
 */
function withoutCompileCacheUse(rel, text) {
  if (!COMPILE_CACHE_FILE.test(rel)) return text;
  if ((text.match(MODULE_REQUIRE) || []).length !== 1) return text;
  const decl = MODULE_DECL.exec(text);
  if (!decl) return text;
  const rest = text.slice(0, decl.index) + text.slice(decl.index + decl[0].length);
  let uses = 0;
  for (const m of rest.matchAll(/[A-Za-z_$][\w$]*/g)) {
    if (m[0] !== decl[1] || rest[m.index - 1] === '.' && rest[m.index - 2] !== '.') continue;
    if (!ENABLE_COMPILE_CACHE_MEMBER.test(rest.slice(m.index + m[0].length))) return text;
    uses++;
  }
  return uses ? rest : text;
}
// lib/agents/launcher.js keeps, as a string constant, the small program it starts with `node -e` to check the
// SHA-256 of the hook runner and then run those same bytes (VERIFY_JS). That text names the "module" built-in and
// process.mainModule, but it is never loaded by the bundle: it runs in a separate Node.js process and loads only the
// runner file it was given. It is allowed only when the whole statement is byte for byte the reviewed one; any change
// to it changes this hash and the build refuses it again until the new text is reviewed. The statement splices
// CHANGED_RC into the program text, so the program also depends on that constant: the file must declare it exactly
// once as a plain integer (const CHANGED_RC = <digits>;), or the exception does not apply. CHANGED_RC is the only value
// the statement may splice in: everything else, such as the list of vault files the program checks, is written out in
// its string literals, so it is covered by the hash and no other code in the file can change it (verifyJsSpliceOk).
const VERIFY_JS_FILE = /^lib\/agents\/launcher\.js$/;
const VERIFY_JS_START = 'const VERIFY_JS = ';
const VERIFY_JS_SHA256 = 'c5358e4e5ab9858dd0b8dda32af69a9ef82d2987623b3b4d009ac74555e93311';

const CHANGED_RC_DECL = /(?:^|\n)const CHANGED_RC = \d{1,3};\n/g;
const CHANGED_RC_ANY = /\bCHANGED_RC\s*=(?!=)/g;
// The statement must be string literals in double quotes joined by +, with CHANGED_RC as the only other term. A spliced
// expression such as JSON.stringify(list) is refused even if its text were pinned: its value would come from code outside
// the statement (a reassigned JSON.stringify, an Array.prototype.toJSON), which the hash does not cover.
const VERIFY_JS_TERM = '(?:"(?:[^"\\\\\\n]|\\\\.)*"|CHANGED_RC)';
const VERIFY_JS_SHAPE = new RegExp('^const VERIFY_JS = ' + VERIFY_JS_TERM + '(?:\\s*\\+\\s*' + VERIFY_JS_TERM + ')*;\\n$');
function verifyJsSpliceOk(stmt) {
  return VERIFY_JS_SHAPE.test(stmt);
}

/** For lib/agents/launcher.js only: the text without the reviewed VERIFY_JS statement (unchanged otherwise). */
function withoutVerifyJs(rel, text) {
  if (!VERIFY_JS_FILE.test(rel)) return text;
  // the program text includes CHANGED_RC: one plain integer declaration and no other assignment to it
  if ((text.match(CHANGED_RC_DECL) || []).length !== 1 || (text.match(CHANGED_RC_ANY) || []).length !== 1) return text;
  const start = text.indexOf(VERIFY_JS_START);
  if (start < 0 || text.indexOf(VERIFY_JS_START, start + 1) >= 0) return text;
  const end = text.indexOf('";\n', start);
  if (end < 0) return text;
  const stmt = text.slice(start, end + 3);
  if (!verifyJsSpliceOk(stmt)) return text;
  if (crypto.createHash('sha256').update(stmt, 'utf8').digest('hex') !== VERIFY_JS_SHA256) return text;
  return text.slice(0, start) + text.slice(end + 3);
}
const MODULE_BUILTINS = new Set(['module', 'node:module']);
// The released 1.15.0 launcher keeps the same VERIFY_JS as a block (`const VERIFY_JS = ...;` up to a blank line) instead of the
// statement above. That older text is allowed by the same rule: exactly one block, byte for byte the reviewed one (its
// SHA-256 below); any change, a second copy or any other use of those names in the file is still refused. Both
// exceptions are chained below, and each refuses a second copy. Remove this one after the release that ships the
// statement form.
const VERIFY_BLOCK = /const VERIFY_JS = [\s\S]*?;\n\n/g;
const VERIFY_BLOCK_SHA256 = '2a500045b36060f08b61584f4f270d25f41888e7d97b84b589bf188fd94db16b';
function withoutLauncherVerifyScript(rel, text) {
  if (!VERIFY_JS_FILE.test(rel)) return text;
  const blocks = text.match(VERIFY_BLOCK) || [];
  if (blocks.length !== 1) return text;
  if (require('crypto').createHash('sha256').update(blocks[0]).digest('hex') !== VERIFY_BLOCK_SHA256) return text;
  return text.replace(blocks[0], '');
}

// Node's module loader reached without naming the "module" built-in, refused everywhere like the built-in itself. The
// patterns read the source text (comments and strings included), so a mention in a comment is refused too. Limits: they
// match plain property and string forms; a name built at run time (require[['ext', 'ensions'].join('')], a module name
// assembled from pieces, Reflect.get on a computed key) or a loader object passed in from elsewhere is not seen. That is
// the same limit as the rest of this check: it stops code that loads modules from outside the plugin by mistake, not a
// malicious release (see the comment at the top).
const LOADER_ACCESS = [
  ['require.extensions', /\brequire\s*(?:\.\s*extensions\b|\[\s*(['"`])extensions\1\s*\])/],
  ['the loader table (_extensions)', /\b_extensions\b/],
  ['the Module class (module.constructor)', /\b(?:module|main|parent)\s*(?:\.\s*(?:constructor|__proto__)\b|\[\s*(['"`])(?:constructor|__proto__)\1\s*\])/],
  ['the Module class (getPrototypeOf(module))', /\bgetPrototypeOf\s*\(\s*(?:module|require\s*\.\s*main)\b/],
  ['Module.prototype', /\bModule\s*\.\s*prototype\b/],
  ['the internals of the Module class', /\b(?:_load|_cache|_pathCache|_resolveFilename|_findPath|_nodeModulePaths|_resolveLookupPaths|_initPaths|_preloadModules)\b/],
  ['an internal binding', /\bprocess\s*(?:\.\s*(?:binding|_linkedBinding|dlopen)\b|\[\s*(['"`])(?:binding|_linkedBinding|dlopen)\1\s*\])|\binternalBinding\b/],
  ['a module added to require.cache', /\brequire\s*\.\s*cache\s*\[[^\]\n]*\]\s*=(?!=)/],
  // The "module" built-in through another name for require (const r = require; r('module')) or a template literal.
  ['the "module" built-in by name', /\(\s*(['"`])(?:node:)?module\1\s*\)/],
];

/** The loader access LOADER_ACCESS finds in a text, as a short name, or null. */
function loaderAccess(text) {
  for (const [what, re] of LOADER_ACCESS) if (re.test(text)) return what;
  return null;
}

// lib/hooks/runner.js checks, on each call, that the files of the vault client have not changed since install, even
// when the client is not loaded on that call. It hands each file to the .js loader that the launcher installed (VERIFY_JS
// above), with a module that compiles nothing: that loader hashes the file against the install manifest and ends the run
// when it differs, is missing or lies outside the package (fail closed). Reaching that loader needs Node's loader table,
// require('module')._extensions['.js']. This is the one reviewed use outside the launcher: it is allowed only when the
// whole function, from its first line to the closing brace at the start of a line, is byte for byte the reviewed text
// (its SHA-256 below), and the file defines it once. Any change to the function, or any other loader access in the
// runner or in any other file, is still refused.
const VAULT_CHECK_FILE = /^lib\/hooks\/runner\.js$/;
const VAULT_CHECK_START = '\nfunction checkVaultClientFiles() {\n';
const VAULT_CHECK_NAME = /\bfunction\s+checkVaultClientFiles\b/g;
const VAULT_CHECK_SHA256 = '8b18076ad85e8af7d2b6862fe1c31e3d24ae4b81095f1f7f879c38007b296f87';

/** The text of the checkVaultClientFiles function (first line to closing brace, with its newline), or null. */
function vaultCheckFunction(text) {
  const start = text.indexOf(VAULT_CHECK_START);
  if (start < 0 || (text.match(VAULT_CHECK_NAME) || []).length !== 1) return null;
  const end = text.indexOf('\n}\n', start + 1);
  if (end < 0) return null;
  return { start: start + 1, end: end + 3, body: text.slice(start + 1, end + 3) };
}

/** For lib/hooks/runner.js only: the text without the reviewed checkVaultClientFiles function (unchanged otherwise). */
function withoutVaultClientCheck(rel, text) {
  if (!VAULT_CHECK_FILE.test(rel)) return text;
  const fn = vaultCheckFunction(text);
  if (!fn) return text;
  if (crypto.createHash('sha256').update(fn.body, 'utf8').digest('hex') !== VAULT_CHECK_SHA256) return text;
  return text.slice(0, fn.start) + text.slice(fn.end);
}

/**
 * True for a method named import ("async import(key, format) { ... }"): it
 * follows "async", "{", "," or ";" (or starts a line), its parameters are
 * plain names, and a "{" follows on the same line. A call to import() takes
 * an expression, and never has a block on the same line.
 */
function isMethodDefinition(text, start, from) {
  const before = text.slice(Math.max(0, start - 64), start);
  if (!/(?:\basync\s+|[{,;]\s*|(?:^|\n)[ \t]*)$/.test(before)) return false;
  return /^[ \t]*[\w$]+(?:[ \t]*,[ \t]*[\w$]+)*[ \t]*\)[ \t]*\{/.test(text.slice(from, from + 200));
}

/**
 * Calls of import(): for each word import followed by "(" (with spaces and
 * comments allowed in between), its position and the position after "(".
 * A plain scan without backtracking (only our own release files are read).
 */
function importCalls(text) {
  const calls = [];
  IMPORT_WORD.lastIndex = 0;
  let m;
  while ((m = IMPORT_WORD.exec(text))) {
    let i = m.index + m[0].length;
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith('/*', i)) {
        const end = text.indexOf('*/', i + 2);
        i = end < 0 ? text.length : end + 2;
      } else if (text.startsWith('//', i)) {
        const end = text.indexOf('\n', i + 2);
        i = end < 0 ? text.length : end + 1;
      } else {
        break;
      }
    }
    if (text[i] === '(') calls.push({ start: m.index, from: i + 1 });
  }
  return calls;
}

/** import() specifiers of a file; problems for calls whose name is not a plain string. */
function dynamicImports(rel, text, problems) {
  const out = [];
  for (const call of importCalls(text)) {
    if (isMethodDefinition(text, call.start, call.from)) continue;
    const lit = LITERAL_ARG.exec(text.slice(call.from));
    if (lit) out.push(lit[2]);
    else problems.push(rel + ': import() with a computed name cannot be checked');
  }
  const checked = withoutVaultClientCheck(rel, withoutLauncherVerifyScript(rel, withoutVerifyJs(rel, withoutCompileCacheUse(rel, text))));
  // A tarball packed from a CRLF checkout has CRLF line ends, so the reviewed text never matches its hash.
  const crlf = (VERIFY_JS_FILE.test(rel) || VAULT_CHECK_FILE.test(rel)) && text.includes('\r\n') ? ' (this file has CRLF line ends: pack the release from an LF checkout)' : '';
  if (UNCHECKABLE.test(checked)) {
    problems.push(rel + ': uses createRequire, import.meta.resolve, process.mainModule or the "module" built-in, which cannot be checked' + crlf);
  }
  const loader = loaderAccess(checked);
  if (loader) problems.push(rel + ': reaches Node\'s module loader directly (' + loader + '), which cannot be checked' + crlf);
  return out;
}

function hasFile(files, rel) {
  return files.has(rel);
}

// Conditions active when Node imports an ES module or runs import().
const IMPORT_CONDITIONS = new Set(['node', 'import', 'module-sync', 'default']);

/**
 * True when a target in "exports" names a bundled file inside the package
 * (null, missing and "../" targets are not). In a condition object, the
 * first key that is an active condition decides, as in Node.
 */
function exportTarget(files, pkgDir, target) {
  if (typeof target === 'string') {
    if (!target.startsWith('./')) return false;
    const rel = path.posix.normalize((pkgDir ? pkgDir + '/' : '') + target.slice(2));
    if (pkgDir && !rel.startsWith(pkgDir + '/')) return false;
    if (!pkgDir && rel.startsWith('..')) return false;
    return hasFile(files, rel);
  }
  if (Array.isArray(target)) return target.some((t) => exportTarget(files, pkgDir, t));
  if (target && typeof target === 'object') {
    const cond = Object.keys(target).find((k) => IMPORT_CONDITIONS.has(k));
    return cond !== undefined && exportTarget(files, pkgDir, target[cond]);
  }
  return false;
}

/** True when the bundled package at pkgDir provides the subpath, the way Node resolves it. */
function packageProvides(files, pkgDir, sub) {
  const pkg = pkgJson(files, pkgDir) || {};
  const key = sub ? './' + sub : '.';
  const exp = pkg.exports;
  if (exp !== undefined && exp !== null) {
    const map = typeof exp === 'object' && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith('.')) ? exp : { '.': exp };
    if (key in map) return exportTarget(files, pkgDir, map[key]);
    for (const [k, v] of Object.entries(map)) {
      const star = k.indexOf('*');
      if (star >= 0 && key.startsWith(k.slice(0, star)) && key.endsWith(k.slice(star + 1)) && key.length >= k.length - 1) {
        const middle = key.slice(star, key.length - (k.length - star - 1));
        return exportTarget(files, pkgDir, JSON.parse(JSON.stringify(v).split('*').join(middle)));
      }
    }
    return false;
  }
  const base = pkgDir ? pkgDir + '/' : '';
  if (sub) return [sub, sub + '.js', sub + '.json', sub + '/index.js'].some((c) => hasFile(files, base + c));
  const main = (pkg.main || 'index.js').replace(/^\.\//, '');
  return [main, main + '.js', main + '/index.js'].some((c) => hasFile(files, path.posix.normalize(base + c)));
}

/** Problems with one specifier imported by the bundled file rel. */
function resolveProblem(files, rel, spec) {
  if (MODULE_BUILTINS.has(spec)) return rel + ': imports the "module" built-in, which cannot be checked';
  if (BUILTINS.has(spec)) return null;
  if (spec.startsWith('/') || /^[a-z]+:/i.test(spec)) return rel + ': ' + spec + ' is not a bundled module';
  if (spec.startsWith('.')) {
    // ES modules name the file exactly (no extension search).
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    if (target.startsWith('..') || !hasFile(files, target)) return rel + ': ' + spec + ' is not in the bundle';
    return null;
  }
  const parts = spec.split('/');
  const n = spec.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, n).join('/');
  const sub = parts.slice(n).join('/');
  // Node looks in node_modules of each parent folder; the walk stops at the
  // bundle root, since anything above it is outside the plugin's control.
  let dir = path.posix.dirname(rel);
  for (;;) {
    const cand = (dir === '.' ? '' : dir + '/') + 'node_modules/' + name;
    if (files.has(cand + '/package.json')) {
      return packageProvides(files, cand, sub) ? null : rel + ': ' + spec + ' is not in the bundled ' + name;
    }
    if (dir === '.') break;
    dir = path.posix.dirname(dir);
  }
  // A package can import itself by name only through its own "exports".
  const root = pkgJson(files, '');
  if (root && root.name === name && root.exports !== undefined && packageProvides(files, '', sub)) return null;
  return rel + ': ' + spec + ' would be loaded from outside the bundle';
}

/** Problems with the imports that Node resolves from disk, as strings. */
function checkImports(files) {
  const problems = [];
  const esm = {};
  const requests = new Map();
  for (const [rel, body] of files) {
    if (!/\.(?:[mc]?js)$/.test(rel)) continue;
    const text = body.toString('utf8');
    requests.set(rel, dynamicImports(rel, text, problems));
    if (isEsm(files, rel)) esm[rel] = text;
  }
  if (Object.keys(esm).length) {
    for (const [rel, specs] of Object.entries(esmRequests(esm))) {
      if (!Array.isArray(specs)) problems.push(rel + ': does not parse as an ES module (' + specs.error + ')');
      else requests.get(rel).push(...specs);
    }
  }
  for (const [rel, specs] of requests) {
    for (const spec of new Set(specs)) {
      const p = resolveProblem(files, rel, spec);
      if (p) problems.push(p);
    }
  }
  return problems;
}

/* ------------------------------ build ------------------------------ */

/**
 * Problems with a plugin manifest: the plugin must be zn-gate, its version a
 * version number and its description present (the plugin directories list
 * the description). An empty list means the manifest is fit to publish.
 */
function manifestProblems(manifest, label) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return [label + ' is not a JSON object'];
  const problems = [];
  if (manifest.name !== 'zn-gate') problems.push(label + ' names the plugin ' + JSON.stringify(manifest.name) + ', not zn-gate');
  if (typeof manifest.version !== 'string' || !isReleaseVersion(manifest.version)) {
    problems.push(label + ' has version ' + JSON.stringify(manifest.version) + ', which is not a release version (X.Y.Z)');
  }
  if (typeof manifest.description !== 'string' || manifest.description.trim() === '') problems.push(label + ' has no description');
  return problems;
}

/** Every string of a parsed JSON value, at any depth. */
function jsonStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) jsonStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) jsonStrings(v, out);
  return out;
}

/**
 * Problems with the files a hooks.json runs. Each ${rootVar}/<path> in a
 * command or an argument names a file of the plugin: present is the set of
 * those paths (relative to the plugin root, with "/"). Either separator is
 * accepted, since the ZCode Windows arguments use backslashes. A hooks file
 * that runs no file of the plugin is a problem too.
 */
function hookPathProblems(hooks, rootVar, present, label) {
  const problems = [];
  const ref = new RegExp('\\$\\{' + rootVar + '\\}[\\/\\\\]([^\\s"]+)', 'g');
  let refs = 0;
  for (const s of jsonStrings(hooks)) {
    for (const m of s.matchAll(ref)) {
      refs++;
      const rel = m[1].replace(/\\/g, '/');
      if (!present.has(rel)) problems.push(label + ' runs ' + rel + ', which is not in the plugin');
    }
  }
  if (refs === 0) problems.push(label + ' runs no file of the plugin (no ${' + rootVar + '}/ path)');
  return problems;
}

function pluginTree(bundle, version, integrity, source, sourceDir) {
  const out = new Map();
  for (const [rel, from] of PLUGIN_FILES) {
    const abs = path.join(under(sourceDir, from), ...rel.split('/'));
    if (fs.lstatSync(abs).isSymbolicLink()) throw new Error(path.relative(path.resolve(__dirname, '..', '..'), abs) + ' is a symbolic link');
    out.set(rel, fs.readFileSync(abs));
  }
  const manifest = JSON.parse(out.get('.claude-plugin/plugin.json').toString('utf8'));
  if (manifest.version !== version) {
    throw new Error('plugins/zn-gate is pinned to ' + manifest.version + ', the tarball is zn-gate ' + version + ': run pin-release.js first');
  }
  const hooks = JSON.parse(out.get('hooks/hooks.json').toString('utf8'));
  const found = manifestProblems(manifest, 'plugins/zn-gate/.claude-plugin/plugin.json')
    .concat(hookPathProblems(hooks, 'CLAUDE_PLUGIN_ROOT', new Set(out.keys()), 'plugins/zn-gate/hooks/hooks.json'));
  if (found.length) throw new Error('the Claude Code plugin files are not valid:\n  ' + found.join('\n  '));
  const files = {};
  for (const rel of [...bundle.keys()].sort()) files[rel] = sha256(bundle.get(rel));
  const lock = { package: 'zn-gate', version, registry: REGISTRY, integrity, bundled: BUNDLED_DIR, source, files };
  out.set('scripts/zn-gate.lock.json', Buffer.from(JSON.stringify(lock, null, 2) + '\n'));
  out.set('.gitattributes', Buffer.from(GITATTRIBUTES));
  for (const [rel, body] of bundle) out.set(BUNDLED_DIR + '/' + rel, body);
  return out;
}

/**
 * A source file of this repository. A shell script is shipped with LF line ends whatever the checkout did to it
 * (Git for Windows turns LF into CRLF unless a .gitattributes rule says otherwise, and `sh` rejects a CRLF script).
 */
function readSource(abs) {
  const body = fs.readFileSync(abs);
  return abs.endsWith('.sh') ? Buffer.from(body.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : body;
}

/** The tree of the ZCode plugin repository (see ZCODE_FILES). */
function zcodeTree(bundle, version, integrity, source, sourceDir) {
  const out = new Map();
  for (const [rel, from, dest] of ZCODE_FILES) {
    const abs = path.join(under(sourceDir, from), ...rel.split('/'));
    if (fs.lstatSync(abs).isSymbolicLink()) throw new Error(path.relative(path.resolve(__dirname, '..', '..'), abs) + ' is a symbolic link');
    out.set(dest, readSource(abs));
  }
  const manifest = JSON.parse(out.get(ZCODE_DIR + '/.zcode-plugin/plugin.json').toString('utf8'));
  if (manifest.version !== version) {
    throw new Error('plugins/zcode is pinned to ' + manifest.version + ', the tarball is zn-gate ' + version + ': run pin-release.js first');
  }
  const hooks = JSON.parse(out.get(ZCODE_DIR + '/hooks/hooks.json').toString('utf8'));
  const inPlugin = new Set([...out.keys()].filter((rel) => rel.startsWith(ZCODE_DIR + '/')).map((rel) => rel.slice(ZCODE_DIR.length + 1)));
  const found = manifestProblems(manifest, 'plugins/zcode/.zcode-plugin/plugin.json')
    .concat(hookPathProblems(hooks, 'ZCODE_PLUGIN_ROOT', inPlugin, 'plugins/zcode/hooks/hooks.json'));
  if (found.length) throw new Error('the ZCode plugin files are not valid:\n  ' + found.join('\n  '));
  const files = {};
  for (const rel of [...bundle.keys()].sort()) files[rel] = sha256(bundle.get(rel));
  const lock = { package: 'zn-gate', version, registry: REGISTRY, integrity, bundled: BUNDLED_DIR, source, files };
  out.set(ZCODE_DIR + '/scripts/zn-gate.lock.json', Buffer.from(JSON.stringify(lock, null, 2) + '\n'));
  out.set('.gitattributes', Buffer.from(GITATTRIBUTES));
  for (const [rel, body] of bundle) out.set(ZCODE_DIR + '/' + BUNDLED_DIR + '/' + rel, body);
  return out;
}

function checkLimits(tree) {
  const problems = [];
  if (tree.size > MAX_FILES) problems.push(tree.size + ' files (the limit is ' + MAX_FILES + ')');
  for (const [rel, body] of tree) {
    if (body.length >= MAX_BYTES) problems.push(rel + ' is ' + body.length + ' bytes (5 MiB or more)');
    else if (!IMAGE.test(rel) && body.length >= MAX_TEXT_BYTES) problems.push(rel + ' is ' + body.length + ' bytes (256 KiB or more)');
  }
  return problems;
}

async function registryIntegrity(version) {
  const meta = JSON.parse((await get(REGISTRY + '/zn-gate/' + version)).toString('utf8'));
  if (meta.name !== 'zn-gate' || meta.version !== version) throw new Error('unexpected registry metadata');
  const integrity = meta.dist && meta.dist.integrity;
  if (!/^sha512-/.test(integrity || '')) throw new Error('the registry has no sha512 integrity for zn-gate@' + version);
  return integrity;
}

/**
 * Build the tree into out. opts.integrity replaces the registry lookup; only
 * the tests use it (the command line has no such option).
 */
async function build({ tarball, out, integrity, source, target, sourceDir }) {
  if (target !== undefined && target !== 'claude' && target !== 'zcode') throw new Error('unknown target ' + target + ' (claude or zcode)');
  const commit = source || execFileSync('git', ['-C', path.resolve(__dirname, '..', '..'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('the source must be a full commit hash: ' + commit);
  const tgz = fs.readFileSync(tarball);
  const bundle = bundleFiles(tgz);
  const pkg = pkgJson(bundle, '');
  if (!pkg || pkg.name !== 'zn-gate' || !isReleaseVersion(pkg.version)) throw new Error('not a zn-gate release tarball: the version must be a final release (X.Y.Z), got ' + JSON.stringify(pkg.version));
  const expected = integrity || await registryIntegrity(pkg.version);
  const actual = 'sha512-' + crypto.createHash('sha512').update(tgz).digest('base64');
  if (actual !== expected) throw new Error('tarball integrity mismatch: expected ' + expected + ', file ' + actual);
  if (!integrity) {
    const pin = JSON.parse(fs.readFileSync(path.join(under(sourceDir, PLUGIN), 'scripts', 'zn-gate.lock.json'), 'utf8'));
    if (pin.version !== pkg.version || pin.integrity !== actual) {
      throw new Error('the tarball is not the release plugins/zn-gate is pinned to (' + pin.version + ')');
    }
  }

  const importProblems = checkImports(bundle);
  if (importProblems.length) throw new Error('imports that are not checked or do not resolve inside the bundle:\n  ' + importProblems.join('\n  '));
  const tree = target === 'zcode' ? zcodeTree(bundle, pkg.version, expected, commit, sourceDir) : pluginTree(bundle, pkg.version, expected, commit, sourceDir);
  const limitProblems = checkLimits(tree);
  if (limitProblems.length) throw new Error('over the plugin directory limits:\n  ' + limitProblems.join('\n  '));

  const root = path.resolve(out);
  // The plugin repository's .git and its own checks (.github) are kept; anything else must be gone.
  if (fs.existsSync(root) && fs.readdirSync(root).some((n) => n !== '.git' && n !== '.github')) throw new Error(out + ' is not empty');
  for (const [rel, body] of tree) {
    const abs = path.resolve(root, ...rel.split('/'));
    if (!abs.startsWith(root + path.sep)) throw new Error('path outside the output folder: ' + rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  return { version: pkg.version, files: tree.size, bundled: bundle.size, target };
}

const USAGE = 'usage: build-plugin-repo.js --tarball <zn-gate-X.Y.Z.tgz> --out <dir> [--source <commit>] [--target claude|zcode] [--source-dir <plugins-dir>]';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!['--tarball', '--out', '--source', '--target', '--source-dir'].includes(k) || v === undefined) throw new Error(USAGE);
    opts[k === '--source-dir' ? 'sourceDir' : k.slice(2)] = v;
  }
  if (!opts.tarball || !opts.out) throw new Error(USAGE);
  return opts;
}

module.exports = { build, readSource, bundleFiles, checkImports, checkLimits, manifestProblems, hookPathProblems, verifyJsSpliceOk, vaultCheckFunction, PLUGIN_FILES, ZCODE_FILES, ZCODE_DIR, BUNDLED_DIR, PRUNE };

if (require.main === module) {
  build(parseArgs(process.argv.slice(2))).then((r) => {
    process.stdout.write('Built the ' + (r.target === 'zcode' ? 'ZCode ' : '') + 'plugin repository for zn-gate ' + r.version + ': ' + r.files + ' files (' + r.bundled + ' bundled)\n');
  }).catch((err) => {
    process.stderr.write('build-plugin-repo: ' + err.message + '\n');
    process.exitCode = 1;
  });
}
