'use strict';
// Sends the installed zn-gate hook one blocked and one allowed Claude Code event and checks the answers.
// Used by the manual Windows on ARM smoke workflow. ZN_GATE_CLI is the path of the installed bin/cli.js.

const { spawnSync } = require('child_process');
const os = require('os');

const cli = process.env.ZN_GATE_CLI;
if (!cli) {
  console.error('ZN_GATE_CLI is not set');
  process.exit(2);
}

function send(command) {
  const event = {
    hook_event_name: 'PreToolUse',
    session_id: 'arm-smoke',
    cwd: os.tmpdir(),
    tool_name: 'Bash',
    tool_input: { command },
  };
  return spawnSync(process.execPath, [cli, 'hook', 'claude-code'], { input: JSON.stringify(event), encoding: 'utf8' });
}

let failed = false;
function expect(ok, message) {
  console.log((ok ? 'ok   ' : 'FAIL ') + message);
  if (!ok) failed = true;
}

console.log('node ' + process.version + ' ' + process.platform + '/' + process.arch);
const blocked = send('cat ~/.aws/credentials');
let decision = null;
try { decision = JSON.parse(blocked.stdout).hookSpecificOutput.permissionDecision; } catch (e) { /* reported below */ }
expect(blocked.status === 0 && decision === 'deny', 'a read of a credentials file is denied (exit ' + blocked.status + ', decision ' + decision + ')');
const allowed = send('npm test');
expect(allowed.status === 0 && allowed.stdout === '', 'a plain npm test passes through (exit ' + allowed.status + ')');
process.exit(failed ? 1 : 0);
