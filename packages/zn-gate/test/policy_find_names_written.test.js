'use strict';
// The find rule knows zn's own files by name (ENTRIES in lib/hooks/find-reach.js). This test reads the names from the code that
// writes them: a new file or folder has to go into that list, or into the table below with the reason why it does not.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ENTRIES } = require('../lib/hooks/find-reach.js');

const LIB = path.join(__dirname, '..', 'lib');
const LISTED = new Set(ENTRIES.flatMap(([rel]) => rel.split('/')));
// Temporary names (*.tmp, *.stale-*, *.corrupt-*) are left out on purpose: they carry a process id or random digits, live for
// an instant next to the file they replace, and the file itself is on the list.
const NOT_LISTED = {
  'rebuilt when it is missing, and cleaning caches is an ordinary thing to ask of find': ['cache', 'compile', 'package-registry-cache.json'],
  'a file or folder of an agent, an editor or a package manager, which zn reads or sets up': ['.claude.json', '.devcontainer.json', '.mcp.json', 'claude_desktop_config.json', 'cli', 'cline_mcp_settings.json', 'composer.json', 'default.mcp.json',
    'deno.json', 'devcontainer.json', 'history.jsonl', 'hooks.json', 'installed_plugins.json', 'jsconfig.json', 'managed-mcp.json', 'managed-settings.json', 'mcp.json', 'mcp_config.json', 'mcp_settings.json', 'memory', 'npm-shrinkwrap.json',
    'oauth_creds.json', 'opencode', 'opencode.json', 'package-lock.json', 'package.json', 'plugin.json', 'plugins', 'projects', 'renovate.json', 'scripts', 'settings.json', 'settings.local.json', 'tasks.json', 'turbo.json', 'zn-gate.json', 'zn-hooks'],
  'a credential file of another program, protected by its own rule': ['accessTokens.json', 'access_tokens.db', 'application_default_credentials.json', 'credentials.db', 'curlrc', 'msal_token_cache.json'],
  'part of the package or of the project, not of the zn folder': ['bin', 'lib', 'package-names.json', 'sarif-2.1.0.json', 'tested-versions.json', 'zn-gate.lock.json', 'zn.config.json', 'zn-canary'],
  'made in a temporary folder, or where the person asked for an export': ['.sigstore.json', 'chain.json', 'checkpoint.sig.json', 'cosign', 'ed.key', 'ed.pub', 'manifest.json', 'ml.key', 'ml.pub', 'records.jsonl', 'records.ocsf.jsonl', 'summary.json', 'zn-ck-'],
};

const NAME_RE = /^[\w.-]*[A-Za-z0-9][\w.-]*\.(?:json|jsonl|lock|log|age|key|pub|sock|pid|db)$/;
const ZN_FOLDER_RE = /\b(?:znHome|userHome|signatureZnDir|znDir)\b|['"]\.zn['"]|ZN_HOME/;

/** The names a source text gives to files, and to folders it joins to a path when it knows zn's folder. */
function namesIn(source) {
  const code = source.replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, '');
  const out = new Set();
  for (const m of code.matchAll(/(['"`])([^'"`\s]*)\1/g)) { const name = m[2].split('/').pop(); if (NAME_RE.test(name)) out.add(name); }
  if (!ZN_FOLDER_RE.test(code)) return out;
  for (const j of code.matchAll(/path\.join\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)) {
    for (const m of j[1].matchAll(/,\s*(['"])([a-z][a-z0-9-]*)\1\s*(?=,|$)/g)) out.add(m[2]);
  }
  return out;
}

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : /\.js$/.test(e.name) && e.name !== 'find-reach.js' ? [p] : [];
  });
}

test('every name the code writes in the zn folder is on the list of the find rule, or has a reason not to be', () => {
  const excused = new Set(Object.values(NOT_LISTED).flat());
  const missing = [];
  const seen = new Set();
  for (const file of sources(LIB)) {
    for (const name of namesIn(fs.readFileSync(file, 'utf8'))) {
      seen.add(name);
      if (!LISTED.has(name) && !excused.has(name)) missing.push(name + ' (' + path.relative(LIB, file) + ')');
    }
  }
  assert.deepEqual(missing, [], 'add these to ENTRIES in lib/hooks/find-reach.js, or to NOT_LISTED with the reason');
  assert.deepEqual([...excused].filter((x) => !seen.has(x)), [], 'no longer in the code');
  for (const known of ['secrets.age', 'audit.jsonl', 'config.json', 'baselines', 'session.key', 'team-upload.lock']) assert.ok(seen.has(known), known);
});

test('a new name is found however it is written', () => {
  for (const code of ["path.join(znHome(), 'new-state.json')", "path.join(home, '.zn', 'newfolder')", "const FILE = 'new-state.jsonl';", 'path.join(base, "newfolder", id + ".json")', '`${dir}/new-state.lock`', "path.join(env.ZN_HOME ? path.resolve(env.ZN_HOME) : path.join(home, '.zn'), 'newfolder')"]) {
    assert.ok([...namesIn(code + "; '.zn'")].some((x) => /^new/.test(x)), code);
  }
  assert.deepEqual([...namesIn("// path.join(znHome(), 'only-a-comment.json')")], []);
});
