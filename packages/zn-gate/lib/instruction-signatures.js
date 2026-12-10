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
 *              "instructionSignatureOffline": true}}              // do not look the signature up in the public log
 * Any other value of "instructionSignatures" counts as on: a setting that cannot be read is never a way to switch the
 * check off. The same goes for the config file itself: when it exists but cannot be used (not readable, not JSON, not an
 * object) the check is on with default settings and says so. Only an absent config file means off.
 *
 * A signature sits next to the file: `<file>.sig` (a detached signature, verified with the key) or `<file>.sigstore.json`
 * / `<file>.bundle` (a Sigstore bundle, verified with the key or with the signer identity). zn does not verify
 * signatures itself and adds no dependency: it runs `cosign verify-blob` when `cosign` is found on PATH. Without it a
 * file that has a signature is reported as not verified, never as fine.
 *
 * The check only warns (it never blocks): a file with a signature that does not verify, a signature zn cannot verify
 * (no cosign, no key), a file with no signature that changed since the last time zn looked at it, and a file that was
 * verified last time and has no signature now. The first time a file is seen only sets the baseline, except that an
 * unsigned file is reported on first sight when a public key or signer identity is set (signatures are expected then).
 * A file over 1 MiB and files past the limit of MAX_FILES per run cannot be checked and are reported, never skipped
 * silently.
 *
 * Known limits (cosign verify-blob signs bytes only): a signature is not bound to a file name or project, so a signed
 * file copied to another name verifies there too, and an older signed version of a file still verifies (no freshness).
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
const TOO_LARGE = Symbol('too large');
// Added to a seen entry ("<path hash>:<content hash>") when that content verified, so a signature removed later is reported.
const SIGNED_MARK = ':s';

/**
 * { on, key, identity, issuer, offline, badConfig, configProblem } from the "hooks" object of the config file.
 * `configProblem` is a short text when the config file exists but cannot be used: the check is then on (with whatever
 * the file does not say left at its default) and reports it.
 */
function settingsOf(hooks, configProblem) {
  const h = hooks && typeof hooks === 'object' ? hooks : {};
  const v = h.instructionSignatures;
  const word = typeof v === 'string' ? v.toLowerCase() : null;
  const off = v === undefined || v === null || v === false || word === 'off';
  const str = (x) => (typeof x === 'string' && x.length > 0 && x.length < 4096 ? x : null);
  let badConfig = false;
  for (const k of ['instructionSignatureKey', 'instructionSignatureIdentity', 'instructionSignatureIssuer']) {
    if (h[k] !== undefined && str(h[k]) === null) badConfig = true;
  }
  const bad = !off && v !== true && word !== 'warn';
  const problem = typeof configProblem === 'string' && configProblem ? configProblem : null;
  return {
    on: !off || problem !== null,
    configProblem: problem,
    key: str(h.instructionSignatureKey),
    identity: str(h.instructionSignatureIdentity),
    issuer: str(h.instructionSignatureIssuer),
    offline: h.instructionSignatureOffline === true,
    badConfig: badConfig || bad,
  };
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

/**
 * True when `p` is `root` or inside it, after both are resolved through symbolic links. A candidate that cannot be
 * resolved is not trusted (true); a root that cannot be resolved says nothing about the candidate (false: its written
 * form is still checked by lexicallyInside).
 */
function insideTree(p, root) {
  let rp;
  let rr;
  try { rp = fs.realpathSync(p); } catch (_) { return true; }
  try { rr = fs.realpathSync(root); } catch (_) { return false; }
  const rel = path.relative(rr, rp);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/** The home folder of the operating-system account (never HOME or USERPROFILE: a project can set those), or null. */
function accountHome() {
  try {
    const z = require('./stats').userHome();
    return z ? path.dirname(z) : null;
  } catch (_) {
    return null;
  }
}

/**
 * True when `root` is not a specific folder: the file system root, the account's home folder, or a folder that holds
 * it. A session that starts in one of those has no project tree to keep the verifier out of, and treating it as one
 * would reject every cosign installed under it (/usr/local/bin, ~/go/bin).
 */
function tooBroadRoot(root, home) {
  const r = path.resolve(root);
  if (path.parse(r).root === r) return true;
  if (!home) return false;
  const forms = [r];
  try { forms.push(fs.realpathSync(r)); } catch (_) { /* the written form is enough */ }
  const homes = [path.resolve(home)];
  try { homes.push(fs.realpathSync(home)); } catch (_) { /* idem */ }
  return forms.some((f) => path.parse(f).root === f || homes.some((h) => lexicallyInside(h, f)));
}

/** True when `p` is `root` or inside it by its written path alone (no link is followed). */
function lexicallyInside(p, root) {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * True when a candidate program is inside an untrusted root by any route: the path as written (before links are
 * followed), the PATH folder after links, or the final target of the program.
 */
function candidateIsUntrusted(dir, name, roots) {
  const lexical = path.join(path.resolve(dir), name);
  const forms = [lexical];
  try { forms.push(path.join(fs.realpathSync(dir), name)); } catch (_) { return true; }
  const rootForms = [];
  for (const r of roots) {
    rootForms.push(r);
    try { rootForms.push(fs.realpathSync(r)); } catch (_) { /* the written form still counts */ }
  }
  if (forms.some((f) => rootForms.some((r) => lexicallyInside(f, r)))) return true;
  return roots.some((r) => insideTree(lexical, r));
}

/**
 * The cosign program on PATH, or null. A program inside one of `untrustedRoots` (the project or session folder, and
 * the folder of the checked file) is never used, whether its path as written, its PATH folder or its final target
 * (after links) is inside such a folder (a root that is the file system root, the account's home folder or a folder that holds it is ignored, and so is a root that cannot be resolved), even when its folder is on PATH as an absolute entry: the project is what is being checked, so it cannot supply the verifier.
 */
function findCosign(pathEnv, untrustedRoots, platform = process.platform) {
  const home = accountHome();
  const roots = (Array.isArray(untrustedRoots) ? untrustedRoots : []).filter((r) => typeof r === 'string' && r.length > 0 && !tooBroadRoot(r, home));
  const dirs = String(pathEnv === undefined ? process.env.PATH || '' : pathEnv).split(path.delimiter).filter(Boolean);
  // On Windows a cosign.exe anywhere on PATH is preferred: a .cmd or .bat is only returned so that statusOf can say why
  // it is not run (Node.js does not start those without a shell, and zn never starts one through a shell).
  const passes = platform === 'win32' ? [['cosign.exe'], ['cosign.cmd', 'cosign.bat']] : [['cosign']];
  for (const names of passes) {
    for (const d of dirs) {
      if (!path.isAbsolute(d)) continue; // a relative PATH entry is the project folder: never run a program from it
      for (const n of names) {
        const p = path.join(d, n);
        if (isFile(p) && !candidateIsUntrusted(d, n, roots)) return p;
      }
    }
  }
  return null;
}

/** True when `tool` is a Windows batch script (.cmd or .bat), which zn does not run. */
function isScriptTool(tool, platform = process.platform) {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(String(tool));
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
  const tool = deps.tool !== undefined ? deps.tool : findCosign(deps.pathEnv, [deps.projectDir, process.cwd(), path.dirname(file)]);
  if (!tool) return 'no_tool';
  if (isScriptTool(tool, deps.platform)) return 'script_tool';
  let r;
  try {
    r = spawnSync(tool, args, { timeout: timeoutFor(deps), windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], shell: false, killSignal: 'SIGKILL' });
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
    if (!st.isFile()) return null;
    if (st.size > MAX_FILE) return TOO_LARGE;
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
  no_tool: 'it has a signature but zn found no `cosign` on PATH to verify it, so it is not verified',
  script_tool: 'it has a signature but the only `cosign` zn found on PATH is a .cmd or .bat script, which zn does not run, so it is not verified (put cosign.exe on PATH)',
  no_key: 'it has a signature but no public key or signer identity is set in the zn config, so it is not verified',
  local_only: 'it has a signature, and checking it needs the public signature log on the network, which ZN_LOCAL_ONLY does not allow, so it is not verified (set instructionSignatureOffline to true to verify without the log)',
  unreadable: 'it has a signature but the file could not be read for verification, so it is not verified',
  too_large: 'it is larger than 1 MiB, so zn did not check it and it is not verified',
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
  // A key or signer identity is set: signatures are expected, so an unsigned file is reported the first time it is seen.
  const keySet = Boolean(settings.key || (settings.identity && settings.issuer));
  if (settings.badConfig) {
    warnings.push('zn: the signed instruction files setting in ~/.zn/config.json is not valid (an unknown value, or a key, identity or issuer that is not text), so signatures may not be verified.');
  }
  const clock = typeof deps.now === 'function' ? deps.now : Date.now;
  const deadline = clock() + (typeof deps.budgetMs === 'number' ? deps.budgetMs : TOTAL_BUDGET_MS);
  if (settings.configProblem) {
    warnings.push('zn: the zn config file (~/.zn/config.json) exists but cannot be used (' + settings.configProblem + '), so the signed instruction files check runs with its default settings and signatures may not be verified.');
  }
  let skipped = 0;
  if (files.length > MAX_FILES) {
    warnings.push('zn: zn checks at most ' + MAX_FILES + ' instruction files per run and there are more here, so the rest are not verified.');
  }
  for (const file of files.slice(0, MAX_FILES)) {
    const content = contentKey(file);
    if (content === null) continue;
    if (content === TOO_LARGE) {
      warnings.push('zn: ' + shownName(file) + ' is not verified: ' + REASONS.too_large + '.');
      continue; // the baseline stays as it was
    }
    if (clock() >= deadline) { skipped += 1; continue; } // out of time: not verified, and the baseline stays as it was
    const pk = digest(path.resolve(file));
    const name = shownName(file);
    const status = statusOf(file, settings, { ...deps, deadline, now: clock });
    if (status === 'verified') {
      // fine
    } else if (status === 'unsigned') {
      const known = next.filter((e) => e.startsWith(pk + ':'));
      if (!known.length) {
        if (keySet) warnings.push('zn: ' + name + ' has no signature, and a public key or signer identity is set, so it is not verified.');
      } else if (known.includes(pk + ':' + content + SIGNED_MARK)) {
        warnings.push('zn: ' + name + ' had a valid signature when zn last checked it and has none now.');
      } else if (!known.includes(pk + ':' + content)) {
        warnings.push('zn: ' + name + ' changed since zn last checked it and has no signature.');
      }
    } else {
      warnings.push('zn: ' + name + ' is not verified: ' + REASONS[status] + '.');
    }
    next = next.filter((e) => !e.startsWith(pk + ':'));
    next.push(pk + ':' + content + (status === 'verified' ? SIGNED_MARK : ''));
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
  // The list may be longer than MAX_FILES, so that check() can say the rest was not verified; it is bounded here.
  const add = (p) => { if (out.length < MAX_FILES * 4 && isFile(p) && !out.includes(p)) out.push(p); };
  // The user-level files come first: the folder of a project can hold many memory files, and they must not push these out.
  if (home) {
    add(path.join(home, '.claude', 'CLAUDE.md'));
    add(path.join(home, '.codex', 'AGENTS.md'));
    add(path.join(home, '.gemini', 'GEMINI.md'));
  }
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
  return out.filter((p) => !p.endsWith(SIG_SUFFIX) && !BUNDLE_SUFFIXES.some((s) => p.endsWith(s)));
}

module.exports = { settingsOf, findCosign, statusOf, check, filesFor };
