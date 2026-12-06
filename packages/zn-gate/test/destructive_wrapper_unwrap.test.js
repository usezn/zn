'use strict';

process.env.ZN_STATS = 'off';

// Wrappers that were missing from the unwrap tables (unshare, setpriv, prlimit, numactl, systemd-run, pkexec, watch, parallel,
// cpulimit, faketime, bwrap, firejail, gosu, su-exec, setarch, newgrp, xvfb-run, torify), runuser -T (a flag), and the command
// strings of runuser, flock, script, sg and su (-c, --command, --session-command) read like sh -c. An unknown leading program
// followed by a program zn reads is read as a possible wrapper. The cases are shared with the Python package
// (fixtures/wrapper_unwrap_cases.json). Only the text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { checkCommand } = require('../lib/destructive');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'wrapper_unwrap_cases.json'), 'utf8')).cases;
const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('shared unwrap cases: each command gets the expected rule', () => {
  assert.ok(CASES.length >= 60);
  for (const c of CASES) assert.equal(rule(c.cmd), c.rule, c.cmd);
});
