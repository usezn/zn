'use strict';

// zn run whose output reader closes early (for example `zn run -- yes | head -1`): the program is stopped
// and zn run ends with 141 (128 + SIGPIPE), as a shell does, instead of running on forever.
// The test starts the real bin/cli.js, so the pipe and the stdout error handling are the shipped ones.
// On POSIX the program gets SIGTERM (then SIGKILL after a short grace period). On Windows there are no
// POSIX signals: kill() ends the process directly, and zn run still exits with the same 141.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { tempDir } = require('./helpers/tmp');

const CLI_JS = path.resolve(__dirname, '..', 'bin', 'cli.js');

// Program that writes without end and does not stop on its own.
const ENDLESS_CHILD = [
  "'use strict';",
  "setInterval(() => { process.stdout.write('y\\n'); }, 0);",
].join('\n');

test('a closed stdout stops the program, and zn run exits with 141', { timeout: 30000 }, async (t) => {
  const dir = tempDir(t, 'zn-broker-closed-out-');
  const child = path.join(dir, 'child.js');
  fs.writeFileSync(child, ENDLESS_CHILD);
  const proc = spawn(process.execPath, [CLI_JS, 'run', '--', process.execPath, child], {
    env: { ...process.env, HOME: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((resolve) => proc.on('exit', (code, sig) => resolve({ code, sig })));
  // The reader takes one chunk and then goes away, like `head -1`.
  await new Promise((resolve, reject) => {
    proc.stdout.once('data', resolve);
    proc.stdout.once('error', reject);
  });
  proc.stdout.destroy();
  const { code, sig } = await exited;
  assert.equal(sig, null, 'zn run should exit with a code, not a signal: ' + stderr);
  assert.equal(code, 141, stderr);
});
