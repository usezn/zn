'use strict';
process.env.ZN_STATS = 'off';

// The code that another program hands to an interpreter (env node -e "...", uv run python -c "...") is read like the code of the interpreter on
// its own. Each value is made up, and every command is text given to the check; none is run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers/tmp');
const policy = require('../lib/hooks/policy');

function setup(t) {
  const home = fs.realpathSync(tempDir(t, 'zn-behind-'));
  for (const d of ['proj', '.aws', '.zn']) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), 'made up\n');
  fs.writeFileSync(path.join(home, 'proj', 'k.pem'), '-----BEGIN ' + 'PRIVATE KEY-----\nbWFkZSB1cA==\n-----END ' + 'PRIVATE KEY-----\n');
  return { home, cwd: path.join(home, 'proj'), env: { HOME: home } };
}

const BEHIND = ['', 'env ', 'env A=1 ', 'env -i ', 'sudo ', 'sudo -u me ', 'time ', 'timeout 5 ', 'nice -n 5 ', 'nohup ', 'npx ', 'xargs ', 'uv run ', 'poetry run ', 'docker run img ', 'command ', 'exec '];

test('a secret file named in code behind another program is refused', (t) => {
  const o = setup(t);
  const h = o.home.split(path.sep).join('/');
  for (const b of BEHIND) for (const f of [h + '/.aws/credentials', h + '/.zn/vault.age', 'k.pem']) {
    for (const c of [b + 'node -e "require(\'fs\').readFileSync(\'' + f + '\')"', b + 'python3 -c "print(open(\'' + f + '\').read())"']) assert.match(String(policy.bashDenial(c, o)), /^zn/, c);
  }
});

test('an interpreter named by its path is found too', (t) => {
  const o = setup(t);
  const f = o.home.split(path.sep).join('/') + '/.aws/credentials';
  for (const py of ['/usr/bin/python3', './venv/bin/python', '"C:/Program Files/Python312/python.exe"', '/opt/x/python3.11']) for (const b of ['', 'env ', 'sudo ', 'uv run ']) {
    const c = b + py + ' -c "print(open(\'' + f + '\').read())"';
    assert.match(String(policy.bashDenial(c, o)), /^zn/, c);
  }
});

test('daily commands with an interpreter behind another program are allowed', (t) => {
  const o = setup(t);
  for (const c of ['env node server.js', 'uv run python -m pytest -x', 'uv run python -c "import sys; print(sys.version)"', 'sudo python3 setup.py install', 'time node -e "console.log(1+1)"', 'apt-get install -y python3 nodejs',
    'env NODE_ENV=test node --test a.test.js', "timeout 60 bash -c 'npm test'", 'docker run -e A=1 python:3 python -c "print(1)"', 'env python3 -c "open(\'a.txt\',\'w\').write(\'x\')"', 'grep -rn python docs -e aws', 'pip install python-dotenv', 'sudo /usr/bin/python3 -c "print(1)"', 'env ./venv/bin/python app.py -c conf.toml', 'ls -l /usr/bin/python3 -p']) {
    assert.equal(policy.bashDenial(c, o), null, c);
  }
});
