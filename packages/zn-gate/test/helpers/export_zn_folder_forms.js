'use strict';

// Prints, for every case in test/fixtures/zn_folder_forms.json, whether the Node policy refuses the shell command
// (policy.bashDenial, on a POSIX platform, with the case's fictitious home folder). The Python package gives its own
// verdict for the same command in packages/zn-gate-py/tests/test_zn_folder_path_forms_parity.py and the two must match.
//
// Usage: node test/helpers/export_zn_folder_forms.js [cases.json]

process.env.ZN_STATS = 'off';

const fs = require('fs');
const path = require('path');

const real = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { value: 'linux' });
const policy = require('../../lib/hooks/policy');

const file = process.argv[2] || path.join(__dirname, '..', 'fixtures', 'zn_folder_forms.json');
const { cases } = JSON.parse(fs.readFileSync(file, 'utf8'));

const out = cases.map((c) => {
  const o = { cwd: c.home + '/proj', home: c.home, env: {} };
  return { refuse: Boolean(policy.bashDenial(c.command, o)) };
});
Object.defineProperty(process, 'platform', real);
process.stdout.write(JSON.stringify(out));
