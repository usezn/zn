'use strict';

// Times shown to people say their zone: the evidence tail and the vault session end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { logEvidence } = require('../lib/evidence');
const { untilText } = require('../lib/vault/cli');

const CLI = path.join(__dirname, '..', 'bin', 'cli.js');

test('evidence --tail marks its clock times as UTC', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zn-zone-'));
  const file = path.join(home, '.zn', 'evidence.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  logEvidence({ verdict: 'ALLOW', phase: 'pre', tool_name: 'Bash', agent_environment: 'claude-code', rule: 'r', reason: 'x' }, file);
  const r = spawnSync(process.execPath, [CLI, 'evidence', '--tail', '5'], {
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, ZN_HOME: path.join(home, '.zn'), TZ: 'Asia/Kolkata' },
  });
  assert.match(r.stdout, /^ {2}\d\d:\d\d:\d\d UTC \[/m, r.stdout + r.stderr);
  fs.rmSync(home, { recursive: true, force: true });
});

test('untilText names the zone of its local clock time', () => {
  const saved = process.env.TZ;
  try {
    for (const tz of ['UTC', 'Europe/Madrid', 'Asia/Kolkata', 'Pacific/Chatham']) {
      process.env.TZ = tz;
      const now = new Date(2026, 9, 20, 10, 0, 0).getTime();
      const text = untilText(new Date(now + 8 * 3600000).toISOString(), now);
      assert.match(text, /^\d\d:\d\d (UTC|GMT[+-]\d{1,2}(:\d\d)?) \(in 8 h\)$/, tz + ': ' + text);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});
