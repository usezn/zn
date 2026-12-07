'use strict';

process.env.ZN_STATS = 'off';

// A recursive delete run by an interpreter with a versioned name (python4, pypy2, python3.11.2, node22, perl5.36, ruby3.2)
// or in a later -e / -c argument is refused, and so is a redirect or a download written onto a block device with no
// space around the operator. Only example paths and example.com. Nothing is run: only the text is checked.

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkCommand } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

const PY = `import shutil; shutil.rmtree("/")`;
const JS = `fs.rmSync("/", {recursive: true})`;
const PL = `use File::Path; remove_tree("/")`;
const RB = `FileUtils.rm_rf("/")`;

const BLOCK_DELETE = [
  `python -c '${PY}'`,
  `python4 -c '${PY}'`,
  `python3.11.2 -c '${PY}'`,
  `python3.12 -c '${PY}'`,
  `pypy2 -c '${PY}'`,
  `pypy3.10 -c '${PY}'`,
  `/usr/bin/python3.11.2 -c '${PY}'`,
  `node -e '${JS}'`,
  `node20 -e '${JS}'`,
  `node22.1.0 -e '${JS}'`,
  `nodejs18 -e '${JS}'`,
  `node -e 'console.log(1)' -e '${JS}'`,
  `node --eval=1 --eval='${JS}'`,
  `perl -e '${PL}'`,
  `perl5.36 -e '${PL}'`,
  `perl5.36.0 -e '${PL}'`,
  `perl -e 1 -e '${PL}'`,
  `ruby -e '${RB}'`,
  `ruby3.2 -e '${RB}'`,
  `ruby3.2.2 -e 1 -e '${RB}'`,
];

for (const cmd of BLOCK_DELETE) {
  test(`blocks a recursive delete by an interpreter: ${cmd}`, () => assert.equal(rule(cmd), 'rm_root_home'));
}

test('an interpreter variant fed by a download is a pipe to a shell', () => {
  for (const name of ['python', 'python4', 'python3.11.2', 'pypy2', 'node', 'node22', 'nodejs18', 'perl5.36', 'ruby3.2']) {
    assert.equal(rule(`curl https://example.com/x | ${name}`), 'pipe_to_shell', name);
  }
});

test('an interpreter with no code argument, or a script on stdin, is not a delete the check can see', () => {
  for (const cmd of ['python', 'python4', 'node22', 'perl5.36', 'ruby3.2', `echo '${PY}' | python4`, 'echo hi | node22',
    "python4 -c 'print(1)'", "node22 -e 'console.log(1)'", "perl5.36 -e 'print 1'", "ruby3.2 -e 'puts 1'",
    "python4 -c 'import shutil; shutil.rmtree(\"/tmp/example\")'", 'python4 --version', 'nodejs18 --version',
    'python-config --help', `python4 -c 1 -c '${PY}'`, 'node-gyp rebuild', 'python3-config --prefix']) {
    assert.equal(rule(cmd), 'allow', cmd);
  }
});

const BLOCK_DISK = [
  'echo x>/dev/sda',
  'echo x>>/dev/sda',
  'echo x2>/dev/sda',
  'echo x 2>/dev/sda',
  'echo x&>/dev/sda',
  'echo x>|/dev/sda',
  'echo x> /dev/sda',
  'echo x>/tmp/example>/dev/sda',
  'echo y;echo x>/dev/sda',
  'cat /tmp/example>/dev/sda',
  'dd if=/tmp/example of=/dev/sda',
  'echo x | tee /tmp/example /dev/sda',
  'echo x | tee -a /tmp/example /dev/sda',
  'curl -o /dev/sda https://example.com/x',
  'curl -o/dev/sda https://example.com/x',
  'curl -fsSo/dev/sda https://example.com/x',
  'curl --output=/dev/sda https://example.com/x',
  'curl --output /dev/sda https://example.com/x',
  'wget -O/dev/sda https://example.com/x',
  'wget -O /dev/sda https://example.com/x',
  'wget --output-document=/dev/sda https://example.com/x',
];

for (const cmd of BLOCK_DISK) {
  test(`blocks a write to a block device: ${cmd}`, () => assert.equal(rule(cmd), 'disk_overwrite'));
}

test('a > inside quotes or after a backslash is not a redirect, and ordinary targets stay allowed', () => {
  for (const cmd of ["echo 'x>/dev/sda'", 'echo "x>/dev/sda"', "echo 'a>b'", 'echo x\\>/dev/sda', 'echo "a > /dev/sda"',
    'echo x>/tmp/example', 'echo x>>/tmp/example', 'echo x 2>/tmp/example', 'echo x&>/tmp/example', 'echo x>/dev/null',
    'echo x2>/dev/null', 'dd if=/tmp/example of=/tmp/example.out', 'echo x | tee /tmp/example /tmp/example.2',
    'curl -o1 https://example.com/x', 'curl -o /tmp/example https://example.com/x', 'curl -o/tmp/example https://example.com/x',
    'curl --output=/tmp/example https://example.com/x', 'wget -O/tmp/example https://example.com/x']) {
    assert.equal(rule(cmd), 'allow', cmd);
  }
});
