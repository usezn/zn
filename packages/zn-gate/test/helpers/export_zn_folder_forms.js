'use strict';

// Prints, for every case in test/fixtures/zn_folder_forms.json, whether the Node policy refuses the shell command
// (policy.bashDenial, with the case's platform and its fictitious home folder). The platform is "linux" unless the case
// says "win32", which uses a second copy of the policy bound to the Windows path module, as
// test/path_normalization_cases.test.js does. The Python package gives its own verdict for the same command in
// packages/zn-gate-py/tests/test_zn_folder_path_forms_parity.py and the two must match.
//
// Each answer also carries the version of the policy rules it came from, so a case that needs a newer policy than the one
// installed (the case's "node_since") can be left out of the comparison.
//
// Usage: node test/helpers/export_zn_folder_forms.js [cases.json]

process.env.ZN_STATS = 'off';

const fs = require('fs');
const path = require('path');
const Module = require('module');

function loadWin32() {
  const libDir = path.join(__dirname, '..', '..', 'lib');
  const files = [path.join(libDir, 'hooks', 'policy.js'), path.join(libDir, 'destructive.js')];
  for (const f of files) delete require.cache[require.resolve(f)];
  const realLoad = Module._load;
  Module._load = function (request) {
    if (request === 'path') return path.win32;
    return realLoad.apply(this, arguments);
  };
  try {
    return require(files[0]);
  } finally {
    Module._load = realLoad;
  }
}

const real = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { value: 'linux' });
const posixPolicy = require('../../lib/hooks/policy');
const winPolicy = loadWin32();

const file = process.argv[2] || path.join(__dirname, '..', 'fixtures', 'zn_folder_forms.json');
const { cases } = JSON.parse(fs.readFileSync(file, 'utf8'));

const out = cases.map((c) => {
  const win = c.platform === 'win32';
  Object.defineProperty(process, 'platform', { value: win ? 'win32' : 'linux' });
  const sep = win ? '\\' : '/';
  const o = { cwd: c.home + sep + 'proj', home: c.home, env: {} };
  const policy = win ? winPolicy : posixPolicy;
  return { refuse: Boolean(policy.bashDenial(c.command, o)), policy_version: policy.POLICY_RULES_VERSION };
});
Object.defineProperty(process, 'platform', real);
process.stdout.write(JSON.stringify(out));
