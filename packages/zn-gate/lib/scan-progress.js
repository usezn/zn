'use strict';

// Progress for a long scan, shown only when stderr is a terminal that can
// overwrite a line (not TERM=dumb). Nothing is written anywhere else, and
// never to stdout, so JSON, github and piped output stay as they were.
// The Python package prints the same wording (zn_gate/cli.py).

const INTERVAL_MS = 200;

function enabled(stream, env) {
  return Boolean(stream) && stream.isTTY === true && !(env && env.TERM === 'dumb');
}

/** Progress writer for one scan. Every method does nothing when stderr is not a terminal. */
function createScanProgress(stream = process.stderr, env = process.env, now = Date.now) {
  const on = enabled(stream, env);
  const started = now();
  let last = 0;
  let width = 0;
  const show = (text) => {
    const pad = width > text.length ? ' '.repeat(width - text.length) : '';
    width = text.length;
    stream.write('\r' + text + pad);
  };
  const clear = () => {
    if (width > 0) stream.write('\r' + ' '.repeat(width) + '\r');
    width = 0;
  };
  return {
    searching() {
      if (on) show('Looking for files to scan...');
    },
    update(done, total, findings) {
      if (!on) return;
      const t = now();
      if (t - last < INTERVAL_MS) return;
      last = t;
      show(`Scanning: ${done} of ${total} files, ${findings} finding(s)`);
    },
    finish(scanned, findings) {
      if (!on) return;
      clear();
      stream.write(`Scanned ${scanned} file(s), ${findings} finding(s) in ${((now() - started) / 1000).toFixed(1)} s\n`);
    },
  };
}

module.exports = { createScanProgress };
