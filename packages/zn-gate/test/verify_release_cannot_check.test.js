'use strict';

// scripts/verify-release.sh without a gh session: the checks that need the release files report
// CANNOT CHECK with one line that says how to log in, and they are not counted as failures.
// gh and pip are stubs placed first on PATH; the stubs never reach the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const script = path.join(__dirname, '..', '..', '..', 'scripts', 'verify-release.sh');

const GH_STUB = `#!/bin/sh
if [ "$1 $2" = "auth status" ]; then
  if [ "$STUB_GH_SESSION" = "1" ]; then exit 0; fi
  echo "You are not logged into any GitHub hosts." >&2
  exit 1
fi
echo "stub gh: no network in tests" >&2
exit 1
`;
const PIP_STUB = '#!/bin/sh\necho "error: externally-managed-environment" >&2\nexit 1\n';
const FAILING_STUB = '#!/bin/sh\necho "stub: not run in tests" >&2\nexit 1\n';

function setup(t, session) {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'verify-release-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(bin);
  fs.mkdirSync(tmp);
  const stubs = { gh: GH_STUB, pip: PIP_STUB, pip3: PIP_STUB, npm: FAILING_STUB };
  for (const [name, body] of Object.entries(stubs)) {
    fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  }
  return {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    TMPDIR: tmp,
    STUB_GH_SESSION: session ? '1' : '0',
  };
}

function run(env) {
  return spawnSync('bash', [script, '1.14.1'], { env, encoding: 'utf8', timeout: 60000 });
}

function line(out, step) {
  return out.split('\n').find((l) => l.startsWith(`[${step}/5]`)) || '';
}

test('no gh session: step 2 is CANNOT CHECK with the login hint, not FAIL', (t) => {
  const res = run(setup(t, false));
  assert.notEqual(res.status, 0);
  assert.match(
    line(res.stdout, 2),
    /^\[2\/5\] GitHub artifact attestations \.\.\. CANNOT CHECK \(no gh session: run 'gh auth login' and run this script again\): NOT VERIFIED$/,
  );
  assert.match(line(res.stdout, 1), /CANNOT CHECK \(no gh session/);
  assert.doesNotMatch(res.stdout, /\.\.\. FAIL/);
});

test('gh session present: step 2 runs and reports its own result', (t) => {
  const res = run(setup(t, true));
  assert.notEqual(res.status, 0);
  assert.match(line(res.stdout, 2), /^\[2\/5\] GitHub artifact attestations \.\.\. FAIL \(could not download/);
  assert.doesNotMatch(res.stdout, /no gh session/);
});

test('pip refusing to install: step 5 hint names the virtualenv', (t) => {
  const probe = spawnSync('sh', ['-c', 'command -v pypi-attestations || python3 -c "import pypi_attestations"'], {
    encoding: 'utf8',
  });
  const installed = probe.status === 0;
  if (installed) {
    t.skip('pypi-attestations is installed on this machine');
    return;
  }
  const res = run(setup(t, true));
  assert.match(line(res.stdout, 5), /\[5\/5\][^\n]* CANNOT CHECK \(pypi-attestations missing\): NOT VERIFIED$/);
  assert.match(res.stdout, /^ {6}\| pip refuses to install into this Python \(externally-managed-environment\): python3 -m venv \.venv && \. \.venv\/bin\/activate && pip install pypi-attestations$/m);
});
