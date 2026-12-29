'use strict';

// Tests only. Stands in for the disk and for the programs: a call that names the reserved host files.example is written down and answered
// "not there", so nothing a check forgets can leave this computer. Everything else goes to the real function.
const fs = require('fs');
const cp = require('child_process');

// Also drive Q:, which stands for a network drive in the Windows runs.
const HOST_RE = /^(?:(?:[\\/]{2}(?:[?.][\\/]+UNC[\\/]+)?|\/net\/)files\.example(?:[\\/]|$)|(?:[\\/]{2}[?.][\\/])?Q:)/i;
const FILE_CALLS = /^(?:access|exists|l?stat|open|opendir|readdir|readFile|readlink|realpath|createReadStream|statfs|mkdir|writeFile|copyFile|rename|unlink)(?:Sync)?$/;

function watchFar({ wait = 0 } = {}) {
  const asked = [];
  // A computer that does not answer: Windows holds the whole process for about 22 seconds.
  const hold = () => { if (wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); };
  const undo = [];
  const put = (on, name, f) => { const old = on[name]; on[name] = f; undo.push(() => { on[name] = old; }); };
  const watched = (real, name) => {
    const f = function (...args) {
      if (typeof args[0] !== 'string' || !HOST_RE.test(args[0])) return real.apply(this, args);
      asked.push(name + ' ' + args[0]);
      hold();
      if (name === 'existsSync') return false;
      throw Object.assign(new Error('not there'), { code: 'ENOENT' });
    };
    Object.assign(f, real);
    if (typeof real.native === 'function') f.native = watched(real.native, name);
    return f;
  };
  for (const name of Object.keys(fs)) if (FILE_CALLS.test(name) && typeof fs[name] === 'function') put(fs, name, watched(fs[name], name));
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) {
    const real = cp[name];
    put(cp, name, function (...args) {
      const words = [args[0], ...(Array.isArray(args[1]) ? args[1] : []), ...args.map((a) => a && a.cwd)];
      const far = words.find((w) => typeof w === 'string' && HOST_RE.test(w));
      if (far === undefined) return real.apply(this, args);
      asked.push(name + ' ' + far);
      hold();
      return { pid: 0, status: null, signal: null, output: null, stdout: null, stderr: null, error: new Error('not started') };
    });
  }
  return { asked, stop: () => { for (const f of undo.reverse()) f(); } };
}

module.exports = { watchFar };
// Loaded with node -r into a hook process: what was asked is written to the file ZN_TEST_FAR_LOG names.
if (process.env.ZN_TEST_FAR_LOG) {
  const { asked } = watchFar({ wait: Number(process.env.ZN_TEST_FAR_WAIT) || 0 });
  const write = fs.writeFileSync;
  process.on('exit', () => write(process.env.ZN_TEST_FAR_LOG, JSON.stringify(asked)));
}
