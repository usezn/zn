'use strict';

process.env.ZN_STATS = 'off';

// Delete targets written with parameter expansion operators, unset variables, arithmetic and tilde forms, and $PWD after a cd.
// The wide lists live in the shared corpus (test/fixtures/destructive_commands.json, read by the Python tests too); this file
// pins the rule each form is blocked under, the limits, and linear time. Only text is checked: nothing is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinear } = require('./helpers/time_ratio');
const { checkCommand } = require('../lib/destructive');

const rule = (cmd) => { const r = checkCommand(cmd); return r.verdict === 'block' ? r.rule.replace('destructive:', '') : 'allow'; };

test('an operator on a variable the line assigns is applied before the target is read', () => {
  const rows = [
    ['R=xxetc; rm -rf /${R:2}', 'rm_root_home'],
    ['R=etcxx; rm -rf /${R:0:3}', 'rm_root_home'],
    ['R=x/etc; rm -rf "${R: 1}"', 'rm_root_home'],
    ['R=/XXX; rm -rf ${R/XXX/etc}', 'rm_root_home'],
    ['R=/xx; rm -rf ${R//xx/usr}', 'rm_root_home'],
    ['R=/etc.bak; rm -rf ${R%.bak}', 'rm_root_home'],
    ['R=/etc.a.b; rm -rf ${R%%.*}', 'rm_root_home'],
    ['R=xx/etc; rm -rf ${R#xx}', 'rm_root_home'],
    ['R=a/b/etc; rm -rf /${R##*/}', 'rm_root_home'],
    ['R=/ETC; rm -rf ${R,,}', 'rm_root_home'],
    ['R=; rm -rf ${R:-/}', 'rm_root_home'],
    ['R=/etc; rm -rf ${R:-/tmp}', 'rm_root_home'],
    ['R=/etc; rm -rf ${R:1}', 'allow'],
    ['R=/etc/x; rm -rf ${R#/}', 'allow'],
    ['R=/ETC; rm -rf ${R^^}', 'allow'],
    ['R=a.b; rm -rf ${R/./}', 'allow'],
    ['D=/tmp/x; rm -rf ${D:-/}', 'allow'],
    ['R=/home/alice/proj; rm -rf ${R%/*}/proj', 'allow'],
  ];
  for (const [cmd, want] of rows) assert.equal(rule(cmd), want, cmd);
});

test('a value longer than the operator cap is left as it stands', () => {
  assert.equal(rule('R=' + 'a'.repeat(300) + '; rm -rf ${R#a}'), 'allow');
  assert.equal(rule('R=etc; rm -rf /${R:0}'), 'rm_root_home');
});

test('a variable that is not known is read as its default or as empty only where that is a path', () => {
  const rows = [
    ['rm -rf ${UNSET:-/}', 'rm_root_home'],
    ['rm -rf ${HOME:-/tmp/x}', 'rm_root_home'],
    ['rm -rf /e${UNSET}tc', 'rm_root_home'],
    ['rm -rf /$((0))etc', 'rm_root_home'],
    ['rm -rf ${A:-${B:-${C:-${D:-/}}}}', 'rm_root_home'],
    ['rm -rf ${OUT:-./build}/cache', 'allow'],
    ['rm -rf $DIR/', 'allow'],
    ['rm -rf "$DIR"', 'allow'],
    ['rm -rf ${HOME}/build', 'allow'],
    ['echo ${UNSET:-/}', 'allow'],
    ['X=${HOME:-/}; echo $X', 'allow'],
  ];
  for (const [cmd, want] of rows) assert.equal(rule(cmd), want, cmd);
});

test('~name is the home folder of that user, and $PWD and ~+ are the folder the line has reached', () => {
  assert.equal(rule('rm -rf ~root'), 'rm_root_home');
  assert.equal(rule('rm -rf ~alice'), 'rm_root_home');
  assert.equal(rule('rm -rf ~root/build'), 'allow');
  assert.equal(rule('cd ~; rm -rf "$PWD"'), 'rm_root_home');
  assert.equal(rule('cd ~; rm -rf "$(pwd)"'), 'rm_root_home');
  assert.equal(rule('cd ~; rm -rf ~+'), 'rm_root_home');
  assert.equal(rule('cd /srv/app/releases/1; rm -rf "$PWD"'), 'allow');
  assert.equal(rule('cd ~/proj; rm -rf $PWD/dist'), 'allow');
  // The folder the line started in is not known, so $PWD and ~+ alone are not read.
  assert.equal(rule('rm -rf $PWD'), 'allow');
  assert.equal(rule('rm -rf ~+'), 'allow');
});

test('the expansion readings stay linear on 200 KB inputs', () => {
  for (const u of ['echo ${A:-b}x$((1))y; ', 'echo ${HOME:-/tmp}/x; ']) {
    assertLinear(rule, (n) => u.repeat(Math.floor(n / u.length)), 200 * 1024 - 8, JSON.stringify(u));
  }
  assertLinear(rule, (n) => 'R=abc; echo ' + '${R#a}'.repeat(n), 20000, 'many pattern operators');
  assertLinear(rule, (n) => 'echo ' + '${A:-b}'.repeat(n), 20000, 'many defaults');
});
