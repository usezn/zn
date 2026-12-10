'use strict';

/**
 * Opt-in check that the files an agent reads as standing instructions (CLAUDE.md, AGENTS.md, the agent memory files:
 * the list is INSTRUCTION_FILE_NAMES in lib/hooks/policy.js) are signed, and that a change to one is not silent.
 *
 * ~/.zn/config.json:
 *   {"hooks": {"instructionSignatures": true | "warn",         // on; absent, false or "off" = off (the default)
 *              "instructionSignatureKey": "/abs/path/cosign.pub", // public key that verifies the detached signatures
 *              "instructionSignatureIdentity": "name@example.com", // keyless: signer identity (needs the issuer too)
 *              "instructionSignatureIssuer": "https://issuer.example",
 *              "instructionSignatureCosign": "/abs/path/cosign", // optional: the cosign program to run (see below)
 *              "instructionSignatureOffline": true}}              // do not look the signature up in the public log
 * Any other value of "instructionSignatures" counts as on: a setting that cannot be read is never a way to switch the
 * check off.
 *
 * A signature sits next to the file: `<file>.sig` (a detached signature, verified with the key) or `<file>.sigstore.json`
 * / `<file>.bundle` (a Sigstore bundle, verified with the key or with the signer identity). zn does not verify
 * signatures itself and adds no dependency: it runs `cosign verify-blob`, but only a cosign it can trust: one in a system
 * folder on PATH (/usr/bin, /bin, /usr/local/bin, /opt/homebrew/bin, /home/linuxbrew/.linuxbrew/bin; on Windows the cosign, Sigstore and Sigstore\cosign folders under Program Files) or the absolute path in
 * "instructionSignatureCosign". A cosign inside the project or the current folder (also through a link), in a relative
 * or world-writable folder (Windows has no world-writable check: trust there rests on the Program Files folders),
 * is never run: an untrusted project could ship one. A cosign found on PATH is also skipped when the current account
 * can change it or any folder above it (a Homebrew install in a folder the user owns): an agent running as that user
 * could replace it. Such a cosign runs only when the user names it in "instructionSignatureCosign". Without a trusted cosign a file that has
 * a signature is reported as not verified ("cosign was not found in a trusted location"), never as fine.
 *
 * The check only warns (it never blocks): a file with a signature that does not verify, a signature zn cannot verify
 * (no cosign, no key), and a file with no signature that changed since the last time zn looked at it. The first time a
 * file is seen only sets the baseline.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { localOnlyEnv } = require('./env-flag');

const BUNDLE_SUFFIXES = ['.sigstore.json', '.bundle'];
const SIG_SUFFIX = '.sig';
const MAX_FILE = 1024 * 1024;
const VERIFY_TIMEOUT_MS = 5000; // one verification
const TOTAL_BUDGET_MS = 12000; // all verifications of one run: a hook must finish well inside the agent's own limit
const MAX_FILES = 64;

/** { on, key, identity, issuer, offline, badConfig } from the "hooks" object of the config file. */
function settingsOf(hooks) {
  const h = hooks && typeof hooks === 'object' ? hooks : {};
  const v = h.instructionSignatures;
  const word = typeof v === 'string' ? v.toLowerCase() : null;
  const off = v === undefined || v === null || v === false || word === 'off';
  const str = (x) => (typeof x === 'string' && x.length > 0 && x.length < 4096 ? x : null);
  let badConfig = false;
  for (const k of ['instructionSignatureKey', 'instructionSignatureIdentity', 'instructionSignatureIssuer', 'instructionSignatureCosign']) {
    if (h[k] !== undefined && str(h[k]) === null) badConfig = true;
  }
  const bad = !off && v !== true && word !== 'warn';
  return {
    on: !off,
    key: str(h.instructionSignatureKey),
    identity: str(h.instructionSignatureIdentity),
    issuer: str(h.instructionSignatureIssuer),
    offline: h.instructionSignatureOffline === true,
    cosign: str(h.instructionSignatureCosign),
    badConfig: badConfig || bad,
  };
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

/**
 * Folders cosign is taken from: system locations an administrator or a package manager owns, never the project.
 * Windows: the Program Files folders (a cosign installed there by an installer).
 */
function trustedCosignDirs() {
  if (process.platform === 'win32') {
    const dirs = [];
    for (const k of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
      const v = process.env[k];
      if (v && path.isAbsolute(v)) dirs.push(path.join(v, 'cosign'), path.join(v, 'Sigstore'), path.join(v, 'Sigstore', 'cosign'));
    }
    return dirs;
  }
  return ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin'];
}

function real(p) {
  try { return fs.realpathSync(p); } catch (_) { return null; }
}

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function worldWritable(p) {
  if (process.platform === 'win32') return false;
  try { return (fs.statSync(p).mode & 0o002) !== 0; } catch (_) { return true; }
}

/**
 * `file` is a cosign zn may run: a real file, whose resolved path (symlinks followed) is outside the project and the
 * current folder, with no world-writable file or folder on the way. Anything else is refused.
 */
function trustedProgram(file, projectDirs) {
  const resolved = real(file);
  if (!resolved || !isFile(resolved)) return null;
  for (const d of projectDirs) {
    const rd = typeof d === 'string' && path.isAbsolute(d) ? real(d) : null;
    if (rd && inside(resolved, rd)) return null;
  }
  if (worldWritable(resolved) || worldWritable(path.dirname(resolved)) || worldWritable(path.dirname(file))) return null;
  return resolved;
}

/**
 * The cosign program zn may run, or null (fail closed). Looked up in the PATH folders that are also in the list of
 * trusted system folders, or taken from `opts.configured` (an absolute path in the user's own config). A relative PATH
 * entry, a folder of the project or the current folder, a world-writable folder and a link that leads into the project
 * are never used: a project can hold a fake `cosign`, and finding it must not run it.
 */
function findCosign(pathEnv, opts = {}) {
  // The first path the current account can write among the program and the folders above it (see exe.writableBy).
  const writableBy = typeof opts.writableBy === 'function' ? opts.writableBy : require('./exe').writableBy;
  const projectDirs = [...(Array.isArray(opts.projectDirs) ? opts.projectDirs : []), process.cwd()];
  if (typeof opts.configured === 'string' && path.isAbsolute(opts.configured)) {
    return trustedProgram(opts.configured, projectDirs);
  }
  const trusted = (Array.isArray(opts.trustedDirs) ? opts.trustedDirs : trustedCosignDirs()).map(real).filter(Boolean);
  const dirs = String(pathEnv === undefined ? process.env.PATH || '' : pathEnv).split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? ['cosign.exe', 'cosign.cmd', 'cosign.bat'] : ['cosign'];
  for (const d of dirs) {
    if (!path.isAbsolute(d)) continue; // a relative PATH entry is the project folder: never run a program from it
    const rd = real(d);
    if (!rd || !trusted.includes(rd)) continue;
    for (const n of names) {
      const p = trustedProgram(path.join(d, n), projectDirs);
      // A cosign this account can replace is not taken from PATH: only an explicit "instructionSignatureCosign" runs it.
      if (p && !writableBy(p)) return p;
    }
  }
  return null;
}

/** The signature files next to `file`: { bundle, sig } (absolute paths or null). */
function signatureFilesOf(file) {
  const bundle = BUNDLE_SUFFIXES.map((s) => file + s).find(isFile) || null;
  const sig = isFile(file + SIG_SUFFIX) ? file + SIG_SUFFIX : null;
  return { bundle, sig };
}

/**
 * The state of one file: 'unsigned' (no signature file), 'verified', 'failed', 'no_tool' (a signature is there and
 * cosign is not), 'no_key' (a signature is there and the settings say nothing zn can verify it with), 'unreadable'.
 */
function statusOf(file, settings, deps = {}) {
  const { bundle, sig } = signatureFilesOf(file);
  if (!bundle && !sig) return 'unsigned';
  // The path reaches cosign as an argument: only an absolute path (and after `--`) can never be read as a flag.
  if (!path.isAbsolute(file)) return 'unreadable';
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE) return 'unreadable';
  } catch (_) {
    return 'unreadable';
  }
  const keyed = settings.key && path.isAbsolute(settings.key) && isFile(settings.key);
  const keyless = settings.identity && settings.issuer;
  // ZN_LOCAL_ONLY: cosign looks a signature up in the public transparency log unless told not to. Without the person's
  // own "instructionSignatureOffline" choice the file is reported as not verified (never as verified without the log
  // check), and cosign is not started.
  const localOnly = deps.localOnly !== undefined ? deps.localOnly : localOnlyEnv();
  if (localOnly && !settings.offline) return 'local_only';
  const args = ['verify-blob'];
  if (bundle) {
    if (!keyed && !keyless) return 'no_key';
    args.push('--bundle', bundle);
  } else {
    if (!keyed) return 'no_key';
    args.push('--signature', sig);
  }
  if (keyed) args.push('--key', settings.key);
  else args.push('--certificate-identity', settings.identity, '--certificate-oidc-issuer', settings.issuer);
  if (settings.offline) args.push('--insecure-ignore-tlog=true');
  args.push('--', file);
  const tool = deps.tool !== undefined ? deps.tool : findCosign(deps.pathEnv, { trustedDirs: deps.trustedDirs, projectDirs: [deps.projectDir], configured: settings.cosign, writableBy: deps.writableBy });
  if (!tool) return 'no_tool';
  let r;
  try {
    r = spawnSync(tool, args, { timeout: timeoutFor(deps), windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], shell: false });
  } catch (_) {
    return 'failed';
  }
  return r && !r.error && r.status === 0 ? 'verified' : 'failed';
}

function timeoutFor(deps) {
  if (typeof deps.deadline !== 'number') return VERIFY_TIMEOUT_MS;
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  return Math.max(1, Math.min(VERIFY_TIMEOUT_MS, Math.floor(deps.deadline - now)));
}

function digest(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function contentKey(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    return digest(fs.readFileSync(file));
  } catch (_) {
    return null;
  }
}

function shownName(file) {
  const dir = path.basename(path.dirname(file));
  const name = dir === 'memory' || dir === '.claude' || dir === '.github' ? dir + '/' + path.basename(file) : path.basename(file);
  return name.replace(/[^A-Za-z0-9._\/-]/g, '?').slice(0, 80);
}

const REASONS = {
  failed: 'its signature does not verify',
  no_tool: 'it has a signature but cosign was not found in a trusted location (a system folder such as /usr/local/bin, or the path in instructionSignatureCosign), so it is not verified',
  no_key: 'it has a signature but no public key or signer identity is set in the zn config, so it is not verified',
  local_only: 'it has a signature, and checking it needs the public signature log on the network, which ZN_LOCAL_ONLY does not allow, so it is not verified (set instructionSignatureOffline to true to verify without the log)',
  unreadable: 'it has a signature but the file could not be read for verification, so it is not verified',
};

/**
 * Check files. `seen` is the list kept between runs ("<path hash>:<content hash>"). Returns
 * { warnings: [text], seen: [list to keep] }. With the check off it returns no warnings and `seen` as given.
 */
function check(files, settings, seen, deps = {}) {
  const prev = Array.isArray(seen) ? seen.filter((x) => typeof x === 'string') : [];
  if (!settings || !settings.on) return { warnings: [], seen: prev };
  const warnings = [];
  let next = prev.slice();
  if (settings.badConfig) {
    warnings.push('zn: the signed instruction files setting in ~/.zn/config.json is not valid (an unknown value, or a key, identity or issuer that is not text), so signatures may not be verified.');
  }
  const clock = typeof deps.now === 'function' ? deps.now : Date.now;
  const deadline = clock() + (typeof deps.budgetMs === 'number' ? deps.budgetMs : TOTAL_BUDGET_MS);
  let skipped = 0;
  for (const file of files.slice(0, MAX_FILES)) {
    const content = contentKey(file);
    if (content === null) continue;
    if (clock() >= deadline) { skipped += 1; continue; } // out of time: not verified, and the baseline stays as it was
    const pk = digest(path.resolve(file));
    const name = shownName(file);
    const status = statusOf(file, settings, { ...deps, deadline, now: clock });
    if (status === 'verified') {
      // fine
    } else if (status === 'unsigned') {
      const known = next.filter((e) => e.startsWith(pk + ':'));
      if (known.length && !known.includes(pk + ':' + content)) {
        warnings.push('zn: ' + name + ' changed since zn last checked it and has no signature.');
      }
    } else {
      warnings.push('zn: ' + name + ' is not verified: ' + REASONS[status] + '.');
    }
    next = next.filter((e) => !e.startsWith(pk + ':'));
    next.push(pk + ':' + content);
  }
  if (skipped) {
    warnings.push('zn: ' + skipped + (skipped === 1 ? ' instruction file was' : ' instruction files were') + ' not verified: the check ran out of time.');
  }
  return { warnings, seen: next.slice(-500) };
}

/**
 * The instruction files that exist for a session working in `cwd`: the names in `names` in that folder, the
 * project's Claude Code memory folder, and the user-level files of the agents.
 */
function filesFor(cwd, home, names) {
  const out = [];
  const add = (p) => { if (out.length < MAX_FILES && isFile(p) && !out.includes(p)) out.push(p); };
  if (typeof cwd === 'string' && path.isAbsolute(cwd)) {
    for (const n of names) add(path.join(cwd, n));
    add(path.join(cwd, '.claude', 'CLAUDE.md'));
    add(path.join(cwd, '.github', 'copilot-instructions.md'));
    if (home) {
      const memory = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
      try {
        // Only plain Markdown names with a safe character set: a name another program can create is text the model would read.
        for (const e of fs.readdirSync(memory).sort()) {
          if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.md$/.test(e)) add(path.join(memory, e));
        }
      } catch (_) { /* no memory folder */ }
    }
  }
  if (home) {
    add(path.join(home, '.claude', 'CLAUDE.md'));
    add(path.join(home, '.codex', 'AGENTS.md'));
    add(path.join(home, '.gemini', 'GEMINI.md'));
  }
  return out.filter((p) => !p.endsWith(SIG_SUFFIX) && !BUNDLE_SUFFIXES.some((s) => p.endsWith(s)));
}

module.exports = { settingsOf, findCosign, statusOf, check, filesFor };
