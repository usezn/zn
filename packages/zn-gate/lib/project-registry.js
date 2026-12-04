'use strict';

/**
 * The list of projects where `zn hooks install <agent> --project` was run.
 *
 * Project hooks live inside the project, so `zn-gate uninstall` cannot find the projects other than the current
 * folder unless zn remembers them. The list is one private file in zn's home folder (~/.zn/projects.json, or
 * $ZN_HOME/projects.json): mode 0600, written atomically, no duplicates. It holds absolute project folders and agent
 * ids only, nothing from the projects' files. It is a convenience: a missing or unreadable list is treated as empty,
 * and a failure to write it never fails an install.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = 'projects.json';
const MAX_ENTRIES = 500;
const MAX_BYTES = 256 * 1024;

function registryFile(opts = {}) {
  const env = opts.env || process.env;
  const base = env.ZN_HOME ? path.resolve(env.ZN_HOME) : path.join(opts.home || os.homedir(), '.zn');
  return path.join(base, FILE);
}

function validEntry(e) {
  return e && typeof e === 'object' && typeof e.dir === 'string' && path.isAbsolute(e.dir) && e.dir.length < 4096
    && !/[\0\r\n]/.test(e.dir) && typeof e.agent === 'string' && /^[a-z-]{1,40}$/.test(e.agent);
}

/** The recorded projects: [{dir, agent}]. A missing, oversized or damaged file gives []. */
function list(opts = {}) {
  const file = registryFile(opts);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const seen = new Set();
    const out = [];
    for (const e of Array.isArray(data && data.projects) ? data.projects : []) {
      if (!validEntry(e)) continue;
      const k = e.agent + '\0' + e.dir;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ dir: e.dir, agent: e.agent });
    }
    return out;
  } catch (_) {
    return [];
  }
}

function save(entries, opts) {
  const file = registryFile(opts);
  if (!entries.length) {
    try { fs.unlinkSync(file); } catch (_) { /* none */ }
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, projects: entries }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* none */ }
    throw err;
  }
}

const same = (a, b) => a.agent === b.agent && path.resolve(a.dir) === path.resolve(b.dir);

/** Records a project (absolute folder, agent id). Returns true when written; never throws. */
function add(dir, agent, opts = {}) {
  try {
    const e = { dir: path.resolve(dir), agent };
    if (!validEntry(e)) return false;
    const all = list(opts);
    if (all.some((x) => same(x, e))) return true;
    if (all.length >= MAX_ENTRIES) all.shift();
    all.push(e);
    save(all, opts);
    return true;
  } catch (_) {
    return false;
  }
}

/** Forgets a project and agent. Returns true when the list no longer holds it; never throws. */
function remove(dir, agent, opts = {}) {
  try {
    const e = { dir: path.resolve(dir), agent };
    const all = list(opts);
    if (!all.some((x) => same(x, e))) return true;
    save(all.filter((x) => !same(x, e)), opts);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { list, add, remove, registryFile };
