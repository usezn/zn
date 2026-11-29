'use strict';
/* Helper for two_session_hook_config.test.js, not a test. Rewrites a config.json in a loop until it is stopped.
 * argv: MODE (atomic|inplace) FILE MAX_MS
 * Both states keep hooks.blockDestructiveCommands = true, so a hook that reads either one must deny a pipe to a shell.
 * atomic: temporary file, then rename. inplace: truncate and write in place (what an editor or a script may do). */
const fs = require('fs');
const [mode, file, maxS] = process.argv.slice(2);
const small = JSON.stringify({ hooks: { blockDestructiveCommands: true } }, null, 2) + '\n';
const big = JSON.stringify({ hooks: { blockDestructiveCommands: true }, note: 'x'.repeat(4000) }, null, 2) + '\n';
const end = Date.now() + Number(maxS);
let i = 0;
while (Date.now() < end) {
  const text = i % 2 ? small : big;
  if (mode === 'atomic') {
    const tmp = file + '.' + process.pid + '.' + i + '.tmp';
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } else {
    fs.writeFileSync(file, text);
  }
  i++;
  if (i % 50 === 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
}
process.stdout.write(JSON.stringify({ writes: i, mode }) + '\n');
