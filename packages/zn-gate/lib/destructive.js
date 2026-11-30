'use strict';

/**
 * Optional policy for destructive shell commands.
 *
 * Off by default. The agent hooks apply it only when the user turns it on
 * (`{"hooks": {"blockDestructiveCommands": true}}` in ~/.zn/config.json, or
 * ZN_BLOCK_DESTRUCTIVE=1); the SDK function checkCommand() always applies it,
 * because calling it is the opt-in.
 *
 * Narrow on purpose: a command is blocked only when its shape is one of the
 * few below. It is a guardrail against a model's mistake or a bad suggestion,
 * not a sandbox: a command built at run time (`rm -rf "$DIR"` with an empty
 * variable, a script file the agent wrote and then runs) is not seen.
 *
 *   rm_root_home     recursive delete of the home folder, the filesystem root,
 *                    a top-level system folder or a drive root
 *   pipe_to_shell    a download that is run as a script (or by python, node, perl or ruby) without being read
 *   disk_overwrite   dd, mkfs, wipefs ... on a block device, or a redirect to one
 *   perm_root        chmod -R 777 or chown -R on the root or a system folder
 *   fork_bomb        the classic shell fork bomb
 *   rc_download     a download written into a shell startup file
 *
 * A cd or pushd earlier in the same command line is followed: after `cd ~ && find . -delete` the "." is the home folder.
 * A cd made by an earlier tool call, or inside a subshell or a pipeline, is not seen.
 *
 * The command is split with the hook policy's own tokenizer (scanFirstCommand),
 * so quotes and escapes read the same as in the rest of the policy.
 */

const COMMAND_RULES_VERSION = '2026-11-30.4';

const REASONS = {
  rm_root_home: 'it deletes the home folder, the filesystem root or a system folder, recursively',
  pipe_to_shell: 'it downloads a script and runs it without anyone reading it first',
  disk_overwrite: 'it writes to or formats a disk device',
  perm_root: 'it changes permissions or owners across the whole filesystem or a system folder',
  fork_bomb: 'it is a fork bomb, which freezes the machine',
  rc_download: 'it writes downloaded content into a shell startup file or the SSH authorized_keys file, which run on every login or let a key log in',
};

const MAX_DEPTH = 3;
// Same limit as the policy's own tokenizer: enough simple commands for any text under the shell scan cap.
const MAX_SEGMENTS = 50000;
const OVERFLOW = 'too_many_commands';
const OVERFLOW_REASON = 'it has more commands than can be checked, so it is refused rather than guessed at';
const NOT_A_STRING = 'command_not_a_string';
const NOT_A_STRING_REASON = 'it is not text, so it cannot be checked and is refused rather than guessed at';
const MAX_CHARS = 200 * 1024;
const QUOTE_SCAN_MAX = 20000;

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const shellVars = require('./shell-vars');
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'rbash']);
const POWERSHELLS = new Set(['pwsh', 'powershell']);
// A program name with a glob stands for any program that matches it; these are the ones the rules read.
const GLOB_HEAD_RE = /[*?]|\[[^\]]+\]/;
const GLOB_CANDIDATES = ['rm', 'rmdir', 'shred', 'dd', 'chmod', 'chown', 'chgrp', 'find', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'rbash',
  'su', 'curl', 'wget', 'python', 'python3', 'perl', 'ruby', 'node', 'mkfs', 'mkfs.ext4', 'mke2fs', 'mkswap', 'wipefs', 'blkdiscard', 'watch', 'parallel', 'script', 'trap'];
const DOWNLOADERS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'aria2c', 'fetch']);
const RM_HEADS = new Set(['rm', 'remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const CMD_HEADS = new Set(['rd', 'rmdir', 'del', 'erase']);
const DISK_TOOLS = /^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|shred|blkdiscard)$/;
const FIND_TESTS = /^-(?:i?name|i?path|i?wholename|i?regex|type|[acm]time|[acm]min|newer\w*|size|user|group|perm|empty|links|inum|samefile|executable|readable|writable|uid|gid)$/;
// Words that start a command without being one: a group, the branches of if / while / until / for, and negation.
const SHELL_KEYWORDS = new Set(['{', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!']);
const SUDO_ARG_FLAGS = new Set(['-u', '-g', '-h', '-p', '-C', '-T', '-r', '-t', '-U', '-D', '-R', '--user', '--group', '--host', '--prompt',
  '--close-from', '--other-user', '--role', '--type', '--command-timeout', '--chroot']);
// More words than this that could each be the command behind an unsure wrapper chain: the line is refused, not guessed at.
const LATER_HEADS_MAX = 64;

const SYSTEM_DIRS = new Set(['/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib32', '/lib64', '/opt', '/proc', '/root',
  '/sbin', '/srv', '/sys', '/usr', '/var', '/Users', '/System', '/Library', '/Applications', '/private', '/Volumes']);
const HOME_WORDS = new Set(['~', '$home', '${home}', '$userprofile', '${userprofile}', '%userprofile%', '$env:userprofile', '$env:home', '$env:homepath']);
const BLOCK_DEVICE_RE = /^\/dev\/(?:sd[a-z]+\d*|hd[a-z]+\d*|vd[a-z]+\d*|xvd[a-z]+\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|disk\d+(?:s\d+)?|rdisk\d+(?:s\d+)?|md\d+|dm-\d+|mapper\/[A-Za-z0-9._-]+)$/;
const RC_UNIX_RE = /\/\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc)$|\/\.ssh\/authorized_keys2?$|\/fish\/config\.fish$|^\/etc\/(?:profile|bash\.bashrc|zshrc|zsh\/zshrc|environment)$|^\/etc\/profile\.d\//;
const RC_PS_RE = /^\$profile(?:\.\w+)?$|(?:^|[\\/])(?:microsoft\.powershell_)?profile\.ps1$/i;

const QUOTED_RE = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const FORK_BOMB_RE = /(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1(?!\w)/;
// Other fork bombs: a function that calls itself (or another function that calls it back) through a pipe or in the
// background, however it is spelled; an endless loop that starts background jobs without ever waiting; and a loop that
// forks in perl, python, ruby or node. Every pattern is bounded, so the scan stays linear.
const FN_DEF_RE = /(?:(?<![\w:])function\s+([A-Za-z_:][\w:]*)(?:\s*\(\s*\))?|(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\))\s*\{([^{}]{0,4000})\}/g;
const FN_GUARD_RE = /\b(?:if|case|return|exit|while|until|for|test|sleep|read|wait|break)\b|&&|\|\||\[/;
const FN_MAX = 32;
const FORK_LOOP_RE = /(?<![\w.-])(?:while\s+(?:true|:|1|\[\s*(?:1|true)\s*\]|!\s*false)|until\s+(?:false|!\s*true)|for\s*\(\(\s*;\s*;\s*\)\))\s*;?\s*do\b([\s\S]{0,1000}?)(?:\bdone\b|$)/g;
const LOOP_PAUSE_RE = /\b(?:sleep|wait|read|break|timeout|usleep|return|exit)\b/;
const BACKGROUND_RE = /(?<![&|])&(?![&>])/;
// A parallel xargs that starts the function again (f(){ yes | xargs -P0 -n1 -I% bash -c f; }; f) is a fork edge like a pipe or a background call.
const XARGS_PARALLEL_SRC = String.raw`\bxargs\b(?=[^;|&\n]{0,200}(?:-P\s*(?!1\b)\S|--max-procs[= ]\s*(?!1\b)\S))[^;|&\n]{0,200}(?<![\w:])`;
const FORK_CODE_RES = [
  /\bfork\s+while\s+(?:1|true|!0)(?!\w)/,
  /\bwhile\s*\(\s*(?:1|true)\s*\)\s*\{?\s*(?:\w+\s*\.\s*)*fork\b/,
  /\bfor\s*\(\s*;\s*;\s*\)\s*\{?\s*(?:\w+\s*\.\s*)*fork\b/,
  /\bwhile\s+(?:True|1)\s*:\s*(?:\w+\s*\.\s*)?fork\s*\(/,
  /\bloop\s*(?:\{|do)\s*(?:\w+\s*\.\s*)?fork\b/,
  /\bwhile\s+(?:true|1)\s*(?:do)?\s*;?\s*(?:Process\s*\.\s*)?fork\b/,
  /\bwhile\s*\(\s*(?:true|1)\s*\)\s*\{[^}]{0,200}?\b(?:fork|spawn|exec)\w*\s*\(/,
];

function forkCode(code) { return FORK_CODE_RES.some((re) => re.test(code)); }

/* True when the text defines functions that call each other in a cycle with a pipe or a background job on one step of it,
   and calls one of them: f(){ f|f& };f, function f { f | f & }; f, a(){ b|b& };b(){ a|a& };a, f(){ f& f& };f. A function
   whose body can stop (an if, a test, a return, a sleep ...) is not read as a bomb. */
function forkFunctions(text) {
  if (text.indexOf('{') < 0) return false;
  const defs = new Map();
  let n = 0;
  for (const m of text.matchAll(FN_DEF_RE)) {
    if (++n > FN_MAX) break;
    if (!FN_GUARD_RE.test(m[3])) defs.set(m[1] || m[2], m[3]);
  }
  if (!defs.size) return false;
  const names = Array.from(defs.keys());
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const calls = new Map();
  const forks = [];
  for (const [from, body] of defs) {
    calls.set(from, new Set());
    for (const to of names) {
      const t = esc(to);
      if (!new RegExp('(?<![\\w:])' + t + '(?![\\w:])').test(body)) continue;
      calls.get(from).add(to);
      const bg = new RegExp('(?<![\\w:])' + t + '(?![\\w:])\\s*\\)?\\s*(?:&(?![&>])|\\|(?!\\|))').test(body);
      const piped = new RegExp('(?<![|])\\|(?!\\|)&?\\s*\\(?\\s*' + t + '(?![\\w:])').test(body);
      const viaXargs = body.indexOf('xargs') >= 0 && new RegExp(XARGS_PARALLEL_SRC + t + '(?![\\w:])').test(body);
      if (bg || piped || viaXargs) forks.push([from, to]);
    }
  }
  const reaches = (a, b) => {
    const seen = new Set([a]);
    const todo = [a];
    while (todo.length) {
      const x = todo.pop();
      if (x === b) return true;
      for (const y of calls.get(x)) if (!seen.has(y)) { seen.add(y); todo.push(y); }
    }
    return false;
  };
  const loops = forks.filter(([u, v]) => reaches(v, u));
  if (!loops.length) return false;
  // The bomb has to be started: one of the functions that lead into the cycle is called outside the definitions.
  const outside = text.replace(FN_DEF_RE, ';');
  return names.some((x) => loops.some(([u]) => reaches(x, u)) && new RegExp('(?<![\\w:])' + esc(x) + '(?![\\w:])').test(outside));
}

/* True for an endless loop that starts background jobs and never waits or pauses: while true; do bash & done. */
function forkLoop(text) {
  if (text.indexOf('do') < 0) return false;
  for (const m of text.matchAll(FORK_LOOP_RE)) {
    const body = m[1].replace(/\d*>&\d*-?|&>>?/g, ' ');
    if (BACKGROUND_RE.test(body) && !LOOP_PAUSE_RE.test(body)) return true;
  }
  return false;
}

function forkForms(text) {
  const t = text.replace(/\\\r?\n/g, '').replace(/\$\{IFS\}|\$IFS(?![\w])/g, ' ');
  return forkFunctions(t) || forkLoop(t);
}

// Unquoted command substitutions and process substitutions are not split into words by the tokenizer.
// The downloader inside the substitution may be written \curl, env curl, command -p curl or /usr/bin/curl, and the shell
// /bin/sh or env sh. Every quantifier below is over a class that cannot also match the separator after it, so the scan is linear.
const SUBST_DL_SRC = String.raw`(?:(?:env|command|exec|nohup)\s+(?:(?:-\S*|\w+=\S*)\s+)*)?\\?(?:[\w.~-]*\/)*(?:c\\?u\\?r\\?l|w\\?g\\?e\\?t)\b`;
const SUBST_SHELL_SRC = String.raw`(?:[\w.~-]*\/)*(?:ba|z|da|k)?sh`;
const SHELL_RUNS_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])(?:eval|` + SUBST_SHELL_SRC + String.raw`\s+(?:-\w+\s+)*-\w*c)\s+["']?(?:\$\(|` + '`' + String.raw`)\s*` + SUBST_DL_SRC);
const SOURCE_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])(?:source|\.|` + SUBST_SHELL_SRC + String.raw`)\s+(?:-\w+\s+)*<\(\s*` + SUBST_DL_SRC);
// A shell that reads its program from a substitution on stdin: bash < <(curl URL), sh <<< "$(curl URL)".
const SHELL_STDIN_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])` + SUBST_SHELL_SRC + String.raw`\s+(?:-\S*\s+)*(?:<\s*<\(|<<<\s*["']?(?:\$\(|` + '`' + String.raw`))\s*` + SUBST_DL_SRC);
const PS_PIPE_RE = /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b[^|;\n]{0,300}\|\s*(?:iex|invoke-expression)\b|\bdownloadstring\([^)]{0,300}\)\s*\|\s*(?:iex|invoke-expression)\b/i;
const PS_CALL_RE = /(?:^|[\s;&|(])(?:iex|invoke-expression)\b[\s($]*(?:\(\s*)*(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|new-object\s+(?:system\.)?net\.webclient)\b/i;
// PowerShell escapes a character with a backtick (i`wr, Invoke-`Expression). Only a backtick inside a word counts: in
// POSIX shells a backtick starts a command substitution, so the text is never stripped for the other patterns.
const PS_NEXT_PIPE_RE = /\r?\n[ \t]*\|/g;
const PS_TICK_RE = /(?:(?<=[\s|;&(A-Za-z0-9_.-])|^)`(?=[A-Za-z-])/g;
const PS_DISK_RE = /(?:^|[\s;&|(])(?:format-volume|clear-disk)\b/i;

// Code an interpreter runs from its command line (python -c, node -e, perl -e, ruby -e) and a download piped into one.
// The option patterns are linear: an option word that may say "no program from stdin" has at most 32 letters on
// each side of its key letter. A longer word is not taken as such an option, so a pipe into it stays blocked.
const INTERPRETER_RE = /^(?:py|python(?:[23](?:\.\d+)?)?|pypy3?|node(?:js)?|perl|ruby)$/;
const INTERPRETERS = {
  py: { skip: new Set(['-W', '-X']), code: /^-[A-Za-z]*c$/, noStdin: /^(?:-[A-Za-z]{0,32}[cmVh][A-Za-z]{0,32}|--(?:version|help))$/ },
  node: { skip: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader']), code: /^(?:-e|-p|-pe|--eval|--print)$/, noStdin: /^(?:-[A-Za-z]{0,32}[epcvh][A-Za-z]{0,32}|--(?:eval|print|check|version|help|test)(?:=.*)?)$/ },
  perl: { skip: new Set(['-I']), code: /^-[A-Za-z]*[eE]$/, noStdin: /^-[A-Za-z]{0,32}[eEcvVh][A-Za-z]{0,32}$/ },
  ruby: { skip: new Set(['-r', '-I']), code: /^-[A-Za-z]*e$/, noStdin: /^(?:-[A-Za-z]{0,32}[ecvh][A-Za-z]{0,32}|--(?:version|help))$/ },
};
// A recursive-delete call: shutil.rmtree, fs.rmSync / rmdirSync / rm / rmdir, rimraf, File::Path remove_tree / rmtree,
// FileUtils.rm_rf / rm_r / remove_entry, and Perl's unlink glob(...).
const OI_CALL_RE = /\b(rmtree|remove_tree|remove_entry_secure|remove_entry|remove_dir|rm_rf|rm_r|rimraf|removeSync|rmSync|rmdirSync|rmdir|rm)\b(?:\s{0,20}\.\s{0,20}sync\b)?\s{0,20}(\()?/g;
const OI_GLOB_RE = /\bunlink\s{0,20}\(?\s{0,20}glob\b\s{0,20}\(?/g;
const OI_NEEDS_PAREN = new Set(['rimraf', 'removeSync', 'rmSync', 'rmdirSync', 'rmdir', 'rm']);
const OI_NEEDS_RECURSIVE = new Set(['rmSync', 'rmdirSync', 'rmdir', 'rm']);
const OI_RECURSIVE_RE = /\brecursive['"]?\s{0,20}:\s{0,20}(?:true|1|!0)/;
const OI_PATH_WRAP_RE = /^(?:(?:pathlib\s{0,20}\.\s{0,20})?(?:Pure)?(?:Posix)?(?:Windows)?Path\s{0,20}\(\s{0,20}|(?:path|dirname|dir)\s{0,20}=\s{0,20})/;
// The home folder named by an expression and not by a literal: expanduser('~'), os.homedir(), Path.home(), Dir.home, $ENV{HOME} ...
const OI_HOME_RE = /^(?:(?:os\s{0,20}\.\s{0,20}path\s{0,20}\.\s{0,20})?expanduser\s{0,20}\(\s{0,20}['"]~\/?['"]\s{0,20}\)|(?:require\s{0,20}\(\s{0,20}['"](?:node:)?os['"]\s{0,20}\)\s{0,20}\.\s{0,20}|os\s{0,20}\.\s{0,20})?homedir\s{0,20}\(\s{0,20}\)|(?:pathlib\s{0,20}\.\s{0,20})?Path\s{0,20}\.\s{0,20}home\s{0,20}\(\s{0,20}\)|Dir\s{0,20}\.\s{0,20}home\b(?:\s{0,20}\(\s{0,20}\))?|File\s{0,20}\.\s{0,20}expand_path\s{0,20}\(\s{0,20}['"]~\/?['"]\s{0,20}\)|ENV\s{0,20}\[\s{0,20}['"]HOME['"]\s{0,20}\]|\$ENV\s{0,20}\{\s{0,20}['"]?HOME['"]?\s{0,20}\}|os\s{0,20}\.\s{0,20}environ\s{0,20}\[\s{0,20}['"]HOME['"]\s{0,20}\]|os\s{0,20}\.\s{0,20}(?:getenv|environ\s{0,20}\.\s{0,20}get)\s{0,20}\(\s{0,20}['"]HOME['"]\s{0,20}\)|process\s{0,20}\.\s{0,20}env\s{0,20}(?:\.\s{0,20}HOME\b|\[\s{0,20}['"]HOME['"]\s{0,20}\]))/;
const OI_LITERAL_RE = /^[rRbBuUfF]{0,2}(['"`])((?:[^'"`\\\r\n]|\\.){0,200})\1/;
const OI_ENV_HOME_RE = /\$ENV\{['"]?HOME['"]?\}|\$\{?HOME\}?|%USERPROFILE%/gi;

// policy.js requires this file back, so it is loaded on first use. The result is kept: calling require() for every word
// repeats the module lookup (file-system checks), which is slow on Windows and was most of the time of a long line there.
let policyCached = null;
function policyModule() {
  if (policyCached === null) policyCached = require('./hooks/policy');
  return policyCached;
}

function programName(text) {
  return String(text).replace(/^\\+/, '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
}

/* Simple commands of a command line, with the operator that follows each: [{ words: string[], sep }]. */
const BRACE_SPACE_RE = /\$\{[^{}\n'"`$]{0,128}\}/g;
const BRACE_BLANK = '\u0005';

function segmentsOf(cmd, posix = false) {
  const { scanFirstCommand } = policyModule();
  // A blank inside ${...} does not end the word (${R: 1}): it is held back while the line is split, and put back in the words.
  let src = String(cmd);
  let held = false;
  if (src.indexOf('${') >= 0) {
    src = src.replace(BRACE_SPACE_RE, (m) => (/[ \t]/.test(m) ? (held = true, m.replace(/[ \t]/g, BRACE_BLANK)) : m));
  }
  const unhold = held ? (s) => s.split(BRACE_BLANK).join(' ') : (s) => s;
  // 2>&1 and &> are redirections, not the control operator &.
  // A drive root C:\ before a space is a path, not an escaped space.
  let rest = src.replace(/(\d*[<>]+)&(\d+|-)/g, '$1_$2').replace(/&>>?/g, '>').replace(/(^|[\s"'])([A-Za-z]:)\\(?=\s|$)/g, '$1$2/');
  const out = [];
  let guard = 0;
  for (; rest.length && guard < MAX_SEGMENTS; guard++) {
    const scan = scanFirstCommand(rest, posix);
    let sep = scan.operator;
    let adv = scan.end + 1;
    // An unquoted word that starts with # opens a comment: it and the rest of the line are not part of the command.
    const cAt = scan.words.findIndex((w) => rest[w.start] === '#');
    if (cAt >= 0) {
      const nlAt = rest.indexOf('\n', scan.words[cAt].start);
      scan.words.length = cAt;
      scan.end = nlAt < 0 ? rest.length : nlAt;
      sep = nlAt < 0 ? null : '\n';
      adv = scan.end + 1;
    }
    if (sep === '|' || sep === '&') {
      const next = rest[scan.end + 1];
      if (next === sep) { sep += sep; adv++; } else if (sep === '|' && next === '&') { sep = '|&'; adv++; }
    }
    // The text of the command, kept only when it holds a backtick: its substitution starts from the folder reached by then.
    const raw = rest.slice(0, scan.end);
    const entry = { words: scan.words.map((w) => unhold(w.text)), sep, raw: raw.includes('`') || (raw.includes('$(') && raw.includes('"')) ? unhold(raw) : '', opens: 0 };
    out.push(entry);
    rest = rest.slice(adv);
    // A pipe continues over a line break, and its target may be a group: curl URL |<nl>sh, curl URL | (sh).
    // Each ( dropped here is still a group the line closes later: opens counts them so checkSegments pairs the ) with it.
    if (sep === '|' || sep === '|&') {
      const lead = /^(?:\s|\()+/.exec(rest);
      if (lead) {
        entry.opens = lead[0].split('(').length - 1;
        rest = rest.slice(lead[0].length);
      }
    }
  }
  // Unread text left over: the caller must not treat the commands read so far as the whole line.
  out.truncated = rest.length > 0;
  return out;
}

const isPipe = (sep) => sep === '|' || sep === '|&';

const CD_HEADS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const ANCHORED_RE = /^(?:[\\/~$%]|[A-Za-z]:)/;
const NOT_CD = Symbol('not-cd');
// A folder path longer than this (after "." and ".." are resolved) is not followed: the line is refused instead.
const MAX_CWD_CHARS = 4096;
const CWD_OVERFLOW = Symbol('cwd-overflow');
// A folder that stepped above the home folder or a drive root is unknown, and treated as protected for the rest of the line.
const CWD_LOST = Symbol('cwd-lost');

/* The folder a line has reached is kept as an immutable chain: an anchor (the root, a drive, a home word) and the
   segments below it, newest first. A cd adds or drops one segment, so the cost of a step does not depend on how long
   the folder is. kind is 'root', 'drive', 'home' or 'other' (a variable or ~user the line cannot see through). */
function folderRoot(kind, a) { return { kind, a, up: null, seg: '', n: 0, len: a.length }; }

/* One step from folder `f` (a chain, CWD_LOST or null): a segment name, "." or "..". Returns the new folder, CWD_LOST,
   null (unknown) or CWD_OVERFLOW. */
function folderStep(f, seg) {
  if (f === null || f === CWD_LOST || f === CWD_OVERFLOW) return f;
  if (seg === '' || seg === '.') return f;
  if (seg === '..') {
    if (f.n > 0) return f.up;
    if (f.kind === 'home') return CWD_LOST;
    return f.kind === 'other' ? null : f;
  }
  const len = f.len + seg.length + 1;
  if (len > MAX_CWD_CHARS) return CWD_OVERFLOW;
  return { kind: f.kind, a: f.a, up: f, seg, n: f.n + 1, len };
}

function folderWalk(f, path) {
  for (const seg of path.split('/')) {
    f = folderStep(f, seg);
    if (f === null || f === CWD_LOST || f === CWD_OVERFLOW) return f;
  }
  return f;
}

/* The folder an anchored word names (absolute, drive, home or variable). */
function folderOf(word) {
  const t = String(word).replace(/\s+$/, '').replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  const drive = /^[A-Za-z]:(?:\/|$)/.exec(t);
  if (t.startsWith('/')) return folderWalk(folderRoot('root', '/'), t.slice(1));
  if (drive) return folderWalk(folderRoot('drive', t.slice(0, 2) + '/'), t.slice(drive[0].length));
  const first = t.split('/')[0];
  return folderWalk(folderRoot(HOME_WORDS.has(first.toLowerCase()) ? 'home' : 'other', first + '/'), t.slice(first.length + 1));
}

/* The text of the last `m` segments of folder `f`, as a path; when segments are left out it starts at a made-up anchor. */
function folderText(f, m) {
  const segs = [];
  let g = f;
  for (let i = 0; i < m && g.n > 0; i++, g = g.up) segs.push(g.seg);
  segs.reverse();
  const base = g.n > 0 ? '/__' : g.kind === 'root' ? '' : g.a.replace(/\/$/, '');
  return base + (segs.length ? '/' + segs.join('/') : '');
}

/* The working folder a cd or pushd leaves behind: a folder chain, CWD_LOST, or null when it cannot be known (cd -, a
   relative folder from an unknown place, popd). `cwd` is the folder before the command (null = unknown). Returns NOT_CD
   when the words are not a directory change. */
function cdTarget(args, cwd) {
  if (!args.length) return NOT_CD;
  const head = programName(args[0]);
  if (head === 'popd' || head === 'pop-location') return null;
  if (!CD_HEADS.has(head)) return NOT_CD;
  // cmd.exe's /d (change the drive too) is an option, not the folder.
  let ops = args.slice(1).filter((w) => (!/^-[A-Za-z]+$/.test(w) || w === '-') && !((head === 'cd' || head === 'chdir') && /^\/d$/i.test(w)));
  if (ops[0] === '--') ops = ops.slice(1);
  // A bare cd goes home; a bare pushd swaps directories, which is not known here.
  if (!ops.length) return head === 'pushd' || head === 'push-location' ? null : folderOf('~');
  const t = ops[0];
  if (t === '-') return null;
  // Anchored words (absolute, drive, home or variable) name the folder on their own; a relative word follows the old folder.
  if (ANCHORED_RE.test(t)) return folderOf(t);
  return folderRel(cwd, t);
}

/* A relative folder word followed from the folder `cwd` (null = unknown). */
function folderRel(cwd, w) {
  if (cwd === null || cwd === undefined) return null;
  return folderWalk(cwd, String(w).replace(/\s+$/, '').replace(/\\/g, '/'));
}

/* A word read from the folder `cwd`: relative words are joined to it, anchored words are kept. Only as many trailing
   segments of the folder as the word's ".." can reach (plus four) are written out: a protected folder is at most three
   segments deep, so the rest cannot change the answer. */
function fromCwd(cwd, word) {
  const w = String(word);
  if (!cwd || !w || ANCHORED_RE.test(w)) return w;
  if (cwd === CWD_LOST) return '/';
  const ups = w.split(/[\\/]/).filter((s) => s === '..').length;
  // The folder and the word joined are read lexically, so cd /opt && curl -o ../etc/profile names /etc/profile.
  // A ".." out of a home folder stays in the text: dangerousPath and isRcPath read it at both home depths.
  return resolveDots((folderText(cwd, ups + 4) + '/' + w).replace(/\\/g, '/'), 0);
}

/* A startup-file name written from a folder the line lost track of: it may be in the home folder, so it is read from the
   root (a name that is not anchored still ends in the same file name). Used for rc targets only; rm keeps fromCwd. */
function rcFromCwd(cwd, word) {
  if (cwd === CWD_LOST && !ANCHORED_RE.test(String(word))) return '/' + String(word);
  return fromCwd(cwd, word);
}

/* The text of every unquoted or double-quoted `...` command substitution of a command, joined into one text to be read
   as commands, or '' when there is none. An escaped backtick inside one is a nested substitution. One pass over the text. */
function backtickCode(text) {
  const bodies = [];
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") { if (ch === "'") quote = ''; continue; }
    if (ch === '\\') { i++; continue; }
    if (ch === '"') { quote = quote === '"' ? '' : '"'; continue; }
    if (ch === "'" && quote === '') { quote = "'"; continue; }
    if (ch !== '`') continue;
    let body = '';
    let j = i + 1;
    for (; j < text.length && text[j] !== '`'; j++) {
      if (text[j] === '\\' && j + 1 < text.length && (text[j + 1] === '`' || text[j + 1] === '\\')) j++;
      body += text[j];
    }
    bodies.push(body);
    i = j;
  }
  return bodies.join('\n');
}

/* The index of the ) that closes a $( opened just before `from` (text.length when there is none). Quotes inside the
   substitution start afresh, so in "echo $(sh -c "x")" the quoted x belongs to the substitution. `state.deep` is set when
   the nesting is too deep to follow. */
function substEnd(text, from, state, lvl) {
  if (lvl > 64) { state.deep = true; return text.length; }
  let parens = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === "'") { const e = text.indexOf("'", i + 1); if (e < 0) return text.length; i = e; continue; }
    if (ch === '"') { i = dqEnd(text, i, state, lvl); continue; }
    // A comment (a # that starts a word) runs to the end of the line: a ) inside it does not close the substitution.
    if (ch === '#' && (i === from || /[\s;&|()]/.test(text[i - 1]))) { const e = text.indexOf('\n', i); if (e < 0) return text.length; i = e; continue; }
    if (ch === '$' && text[i + 1] === '(') { i = substEnd(text, i + 2, state, lvl + 1); continue; }
    if (ch === '(') parens++;
    else if (ch === ')') { if (parens === 0) return i; parens--; }
  }
  return text.length;
}

/* The index of the " that closes the double-quoted string opened at `at` (a $( inside it is read to its end). */
function dqEnd(text, at, state, lvl) {
  for (let i = at + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '"') return i;
    if (ch === '$' && text[i + 1] === '(') i = substEnd(text, i + 2, state, lvl + 1);
  }
  return text.length;
}

/* A command with a $( ) substitution whose own quotes sit inside a double-quoted string (bash -c "echo $(bash -c "x")")
   is valid bash, but the word scanner reads the inner quote as the end of the outer string and so misreads the shell code
   of the -c. The same command is written here with the quotes of every substitution inside a double-quoted string escaped
   (bash -c "echo $(bash -c \"x\")"), the form the scanner reads right, and the nesting is counted as for any other shell
   string. Returns null when the nesting is too deep to follow. */
function requoteSubstitutions(text) {
  const state = { deep: false };
  const out = requoteText(text, state, 0);
  return state.deep ? null : out;
}

function requoteText(text, state, lvl) {
  // Each level escapes the quotes of the one inside it again, so the text doubles per level: past the shell nesting limit
  // (plus the one level the outer string adds) the line is refused anyway, and the rewriting stops here.
  if (lvl > MAX_DEPTH + 1) { state.deep = true; return text; }
  let out = '';
  let dq = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { out += text.slice(i, i + 2); i++; continue; }
    if (ch === "'" && !dq) {
      const e = text.indexOf("'", i + 1);
      const stop = e < 0 ? text.length - 1 : e;
      out += text.slice(i, stop + 1);
      i = stop;
      continue;
    }
    if (ch === '"') dq = !dq;
    else if (ch === '$' && text[i + 1] === '(') {
      const end = substEnd(text, i + 2, state, lvl);
      const body = requoteText(text.slice(i + 2, end), state, lvl + 1);
      out += '$(' + (dq ? body.replace(/[\\"]/g, '\\$&') : body) + (end < text.length ? ')' : '');
      i = end;
      continue;
    }
    out += ch;
    if (out.length > MAX_CHARS) { state.deep = true; return text; }
  }
  return out;
}

/* The text of every $( ) command substitution that sits inside a double-quoted string (echo "$(...)", x="$(...)"), with
   its own quotes read afresh. The word scanner takes a double-quoted string as data, but bash runs these. Null when the
   nesting is too deep to follow. An unquoted $( ) is not listed: its commands are read as commands of the line. */
function dqSubstBodies(text) {
  const bodies = [];
  const state = { deep: false };
  let dq = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === "'" && !dq) { const e = text.indexOf("'", i + 1); if (e < 0) break; i = e; continue; }
    if (ch === '"') { dq = !dq; continue; }
    if (!dq || ch !== '$' || text[i + 1] !== '(') continue;
    const end = substEnd(text, i + 2, state, 0);
    bodies.push(text.slice(i + 2, end));
    i = end;
  }
  return state.deep ? null : bodies;
}

/* The folder a command runs in when it is wrapped in env -C / sudo -D: `dirs` are the words of its chdir options in
   order, each read from the folder before it (an anchored word wins, a relative one follows the earlier one); `known`
   is the folder before the command (null = unknown). */
function inDir(known, dirs) {
  for (const d of dirs) {
    if (known === CWD_OVERFLOW) return known;
    known = ANCHORED_RE.test(d) ? folderOf(d) : folderRel(known, d);
  }
  return known;
}

function addDir(dirs, w) { if (w) dirs.push(w); }

// Programs that only run another command: more than 32 of them in a row is refused, not read.
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'time', 'builtin', 'setsid', 'nice', 'ionice', 'timeout']);

/* One env option word f (args[i - 1]); returns the index of the next word. Options are read like GNU env (getopt_long "+C:iS:u:v0a:"):
   a short cluster is walked letter by letter, and C, S, u or a take the rest of the cluster or the next word as their value; a long
   option may be an unambiguous prefix (--split-s, --chd). The -S string is kept for a second reading. */
const ENV_LONG = ['ignore-environment', 'null', 'unset', 'chdir', 'split-string', 'argv0', 'debug', 'default-signal', 'ignore-signal', 'block-signal', 'list-signal-handling', 'version', 'help'];
const ENV_LONG_VALUE = new Set(['unset', 'chdir', 'split-string', 'argv0']);
function envOption(f, args, i, dirs, splits) {
  const take = (kind, val, hasVal) => {
    if (!hasVal) { val = i < args.length ? args[i] : undefined; i++; }
    if (val === undefined) return;
    if (kind === 'C') addDir(dirs, val);
    else if (kind === 'S') splits.push(val);
  };
  if (f.startsWith('--')) {
    const eq = f.indexOf('=');
    const key = eq < 0 ? f.slice(2) : f.slice(2, eq);
    if (!key) return i;
    const names = ENV_LONG.filter((n) => n.startsWith(key));
    const name = names.includes(key) ? key : names.length === 1 ? names[0] : null;
    if (name && ENV_LONG_VALUE.has(name)) {
      take(name === 'chdir' ? 'C' : name === 'split-string' ? 'S' : 'u', eq < 0 ? undefined : f.slice(eq + 1), eq >= 0);
    }
    return i;
  }
  for (let k = 1; k < f.length; k++) {
    const c = f[k];
    if (c === 'C' || c === 'S' || c === 'u' || c === 'a') { take(c, f.slice(k + 1), k + 1 < f.length); break; }
  }
  return i;
}

/* The words of a command after wrappers that only run it (sudo, env, VAR=x, nohup, nice, time ...) and shell keywords,
   with the words of the env -C / --chdir and sudo -D / --chdir options: { args, dir, overflow } (dir = null when none;
   overflow = more wrappers than can be followed). */
function unwrapDir(args) {
  let i = 0;
  const dirs = [];
  // VAR=value words in front of the program (also those env takes): the command runs with them in its environment.
  const assigns = [];
  const splits = [];
  // Where the words after the last -S value start: the string is read in place of the option, so what follows it
  // (options env had taken, such as the -rf of env -S "-S rm" -rf DIR) belongs to the command the string names.
  let splitEnd = -1;
  let overflow = false;
  // Set when the chain may not end on the program (see policy.skipWrapper): the caller also reads the later words.
  const chain = { unsure: false };
  // Where the first wrapper starts: when the chain is unsure, the words it skipped as option values are read as commands too.
  let first = -1;
  for (let guard = 0; i < args.length; guard++) {
    // Assignments and keywords can repeat without limit (! ! ! rm -rf ~): they are skipped, not counted as wrappers.
    // So are the words that only introduce a command: function NAME { ...; } (the body is read like any other commands,
    // called or not) and coproc [NAME] { ...; } / coproc CMD (the command runs as a background job).
    while (i < args.length) {
      const w = args[i];
      if (ASSIGN_RE.test(w)) { assigns.push(w); i++; }
      else if (SHELL_KEYWORDS.has(w)) i++;
      else if (w === 'function' && i + 1 < args.length) i += 2;
      else if (w === 'coproc') i += i + 2 < args.length && SHELL_KEYWORDS.has(args[i + 2]) ? 2 : 1;
      else break;
    }
    if (i >= args.length) break;
    const a = args[i];
    const name = programName(a);
    // The guard is used up and the next word is still a wrapper: the rest cannot be read, so the line is refused.
    if (guard >= 32) { overflow = WRAPPERS.has(name) || policyModule().WRAPPER_NAMES.has(name); break; }
    if (first < 0 && (name === 'sudo' || name === 'doas' || name === 'env' || policyModule().WRAPPER_NAMES.has(name))) first = i;
    if (name === 'sudo' || name === 'doas') {
      i++;
      while (i < args.length && args[i].startsWith('-')) {
        const f = args[i++];
        if (f === '-D' || f === '--chdir') { addDir(dirs, args[i++]); continue; }
        if (/^-D./.test(f)) { addDir(dirs, f.slice(2)); continue; }
        if (f.startsWith('--chdir=')) { addDir(dirs, f.slice(8)); continue; }
        if (SUDO_ARG_FLAGS.has(f)) { i++; continue; }
        // A flag zn does not know may take a value (a cluster such as -Eu root, a newer option).
        if (!/^--[^=]+=/.test(f)) chain.unsure = true;
      }
      continue;
    }
    if (name === 'env') {
      i++;
      while (i < args.length && (args[i].startsWith('-') || ASSIGN_RE.test(args[i]))) {
        const f = args[i++];
        if (!f.startsWith('-')) { assigns.push(f); continue; }
        const before = splits.length;
        i = envOption(f, args, i, dirs, splits);
        if (splits.length > before) splitEnd = i;
      }
      continue;
    }
    // Every other wrapper of the shared list (nohup, nice, ionice, timeout, stdbuf, command, exec, xargs, busybox ...).
    const P = policyModule();
    if (P.WRAPPER_NAMES.has(name)) {
      i = P.skipWrapper(args, i, name, chain);
      continue;
    }
    break;
  }
  return { args: args.slice(i), assigns, dir: dirs.length ? dirs : null, splits, splitTail: splitEnd >= 0 ? args.slice(splitEnd) : [], overflow, unsure: chain.unsure, all: first >= 0 ? args.slice(first) : args };
}

/* The words of a command after wrappers and shell keywords. */
function unwrap(args) { return unwrapDir(args).args; }

/* Resolves "." and ".." segments lexically (no filesystem) for a path that starts at a known point: "/", a drive, or a home word.
   A ".." above "/" or a drive root stays there; a ".." that steps out of the home folder is read both ways, since the depth of the real home is not known here (/root is one level, /home/<user> two): depth 2 reads the first step as /home, depth 1 as "/", depth 0 leaves the text alone for a caller that reads both. Relative paths are left alone. */
function resolveDots(t, depth = 2) {
  if (!/(?:^|\/)\.\.?(?:\/|$)/.test(t)) return t;
  let anchor = '';
  let rest = t;
  let home = false;
  const drive = /^[A-Za-z]:(?:\/|$)/.exec(t);
  if (t.startsWith('/')) { anchor = '/'; rest = t.slice(1); }
  else if (drive) { anchor = t.slice(0, 2) + '/'; rest = t.slice(drive[0].length); }
  else {
    const first = t.split('/')[0];
    if (!HOME_WORDS.has(first.toLowerCase())) return t;
    anchor = first + '/'; rest = t.slice(first.length + 1); home = true;
  }
  const out = [];
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg !== '..') { out.push(seg); continue; }
    if (out.length) out.pop();
    else if (home) {
      if (depth === 0) return t;
      home = false; anchor = '/';
      if (depth === 2) out.push('home');
    }
  }
  return anchor + out.join('/');
}

/* The dangerous path a word names, as 'root', 'home' or 'system', or ''. */
function dangerousPath(word) {
  return dangerousPathAt(word, 2) || dangerousPathAt(word, 1);
}

function dangerousPathAt(word, depth) {
  let t = String(word).replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (!t) return '';
  // $"/etc" (a locale-translated string) reaches here as $/etc; ~root and ~name are the home folders of those users.
  t = t.replace(/^\$(?=\/)/, '');
  const user = /^~([A-Za-z_][A-Za-z0-9._-]*)(?=\/|$)/.exec(t);
  if (user) t = (user[1] === 'root' ? '/root' : '/home/' + user[1]) + t.slice(user[0].length);
  t = resolveDots(t, depth);
  // Trailing "/", "/*", "/.*", "/." and a bare "*" (a PowerShell "~\*" reaches the tokenizer as "~*") name the same folder.
  for (let n = 0; n < 4; n++) {
    let s = t.replace(/\/(?:\*|\.\*|\.|\{\*,\.\*\})?$/, '');
    if (s === t && t.length > 1 && t.endsWith('*')) s = t.slice(0, -1);
    if (s === t) break;
    t = s;
    if (t === '') return 'root';
  }
  if (t === '*') return '';
  const low = t.toLowerCase();
  if (HOME_WORDS.has(low)) return 'home';
  if (SYSTEM_DIRS.has(t)) return 'system';
  if (/^\/(?:home|Users)\/[^/*.][^/*]*$/.test(t)) return 'home';
  if (/^[A-Za-z]:$/.test(t)) return 'root';
  if (/^[A-Za-z]:\/(?:windows|windows\/system32|users|program files|program files \(x86\)|programdata)$/i.test(t)) return 'system';
  if (/^[A-Za-z]:\/users\/[^/*]+$/i.test(t)) return 'home';
  return '';
}

function recursiveFlag(w, head) {
  // rm's own short flags only, so PowerShell's -Force is not read as a bundle with an r in it.
  if (/^-[fiIrRdvx]*[rR][fiIrRdvx]*$/.test(w) || w === '--recursive') return true;
  if (/^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?$/i.test(w)) return true;
  return CMD_HEADS.has(head) && /^\/s$/i.test(w);
}

function isCmdFlag(w, head) { return CMD_HEADS.has(head) && /^\/[sqfaA]$/i.test(w); }

/* Words after the command name that are not flags (everything after "--" counts). */
function operands(args, head) {
  const out = [];
  let rest = false;
  for (const w of args) {
    if (!rest && w === '--') { rest = true; continue; }
    if (!rest && (w.startsWith('-') || isCmdFlag(w, head))) continue;
    out.push(w);
  }
  return out;
}

function redirectTargets(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d*>>?\|?$/.test(w)) { if (i + 1 < words.length) out.push(words[i + 1]); continue; }
    const m = /^\d*>>?\|?(.+)$/.exec(w);
    if (m) out.push(m[1]);
  }
  return out;
}

/* The interpreter family of a program name ('py', 'node', 'perl', 'ruby'), or ''. */
function interpreterKind(head) {
  if (!INTERPRETER_RE.test(head)) return '';
  if (head === 'py' || head.startsWith('py')) return 'py';
  return head.startsWith('node') ? 'node' : head;
}

/* The code strings given on the command line of an interpreter (python -c CODE, node -e CODE, perl -e CODE, ruby -e CODE). */
function interpreterCode(kind, rest) {
  const def = INTERPRETERS[kind];
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === '--' || !w.startsWith('-')) break;
    if (def.code.test(w)) {
      if (i + 1 < rest.length) out.push(rest[i + 1]);
      i++;
      if (kind === 'py' || kind === 'node') break;
      continue;
    }
    const m = kind === 'node' ? /^--(?:eval|print)=([\s\S]*)$/.exec(w) : null;
    if (m) { out.push(m[1]); break; }
    if (def.skip.has(w)) i++;
  }
  return out;
}

/* True when the first argument of a delete call names the home folder, the root or a system folder. */
function protectedArgument(tail) {
  let t = tail.replace(/^\s{0,20}/, '');
  const wrap = OI_PATH_WRAP_RE.exec(t);
  if (wrap) t = t.slice(wrap[0].length);
  const home = OI_HOME_RE.exec(t);
  if (home) return /^\s{0,20}(?:[,)}\]]|$)/.test(t.slice(home[0].length));
  const lit = OI_LITERAL_RE.exec(t);
  return Boolean(lit) && Boolean(dangerousPath(lit[2].replace(OI_ENV_HOME_RE, '~')));
}

/* True when interpreter code calls a recursive delete on the home folder, the root or a system folder. */
function codeDeletesProtected(code) {
  for (const m of code.matchAll(OI_CALL_RE)) {
    const name = m[1];
    if (OI_NEEDS_PAREN.has(name) && !m[2]) continue;
    const from = m.index + m[0].length;
    const tail = code.slice(from, from + 300);
    if (OI_NEEDS_RECURSIVE.has(name) && !OI_RECURSIVE_RE.test(tail)) continue;
    if (protectedArgument(tail)) return true;
  }
  for (const m of code.matchAll(OI_GLOB_RE)) {
    const from = m.index + m[0].length;
    if (protectedArgument(code.slice(from, from + 300))) return true;
  }
  return false;
}

/* True when an interpreter in a pipeline reads its program from the pipe: no script file, -c, -e or -m. */
function readsScriptFromStdin(kind, rest) {
  const def = INTERPRETERS[kind];
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === '-') return true;
    if (def.noStdin.test(w)) return false;
    if (w.startsWith('-')) { if (def.skip.has(w)) i++; continue; }
    return false; // a script file: stdin is only data for it
  }
  return true;
}

/* $PWD, ${PWD} and ~+ name the folder the line has reached (after cd ~, $PWD is the home folder). */
function expandPwd(words, known) {
  if (!known || known === CWD_OVERFLOW) return words;
  if (!words.some((w) => w.includes('PWD') || w.startsWith('~+'))) return words;
  const here = known === CWD_LOST ? '/' : folderText(known, known.n) || '/';
  return words.map((w) => w.replace(/\$PWD(?![A-Za-z0-9_])|\$\{PWD\}|^~\+(?=\/|$)/g, () => here));
}

function checkSimple(words, depth, known, rc = 0) {
  words = expandPwd(words, known);
  const un = unwrapDir(words);
  const args = un.args;
  if (un.overflow) return OVERFLOW;
  if (un.dir !== null) {
    known = inDir(known, un.dir);
    if (known === CWD_OVERFLOW) return OVERFLOW;
  }
  // env -S "rm -rf ~": the split strings (env joins their words in order) are a command line of its own, followed by the
  // words after them. One reading for all of them, so the cost does not multiply with the number of -S options.
  // Strings inside strings (env -S "env -S 'rm -rf /home/alice'", env -S "-S rm -rf /home/alice") are read again the same
  // way, up to MAX_DEPTH levels; a deeper one is refused, not skipped.
  if (un.splits.length && depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
  if (un.splits.length) {
    const tail = un.splitTail.map((w) => "'" + w.replace(/'/g, "'\\''") + "'").join(' ');
    // The string is read as the rest of an env command, so env options inside it (-i, -u NAME, -C DIR, -S) are read too.
    const text = un.splits.map((x) => x.replace(/\\_/g, ' ').replace(/\\[tnvfr]/g, ' ')).join(' ');
    const hit = analyze('env ' + text + ' ' + tail, depth + 1, known, false, rc);
    if (hit) return hit;
  }
  // xargs CMD: a parallel xargs that runs itself again is a fork bomb; a here-string is the input that is added to CMD.
  const xi = xargsAt(words);
  if (xi >= 0) {
    const hs = hereString(words.slice(xi + 1));
    const x = xargsParse(hs ? hs.before : words.slice(xi + 1));
    if (xargsBomb(x) && on('fork_bomb')) return 'fork_bomb';
    const cmds = hs && hs.text ? xargsCommands(x, hs.text.split(/\s+/).filter(Boolean)) : [];
    if (cmds.length && depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const c of cmds) {
      const xHit = analyze(c, depth + 1, known, false, rc);
      if (xHit) return xHit;
    }
  }
  if (!args.length) return null;
  const hit = checkHead(args, depth, known, rc, un.assigns);
  if (hit || !un.unsure) return hit;
  // From the first wrapper on, so a word skipped as an option's value is read as a possible command as well.
  return checkLaterHeads(un.all, depth, known, rc);
}

/* Whether the rules below read a command with this program name as its head. */
function headIsRead(name) {
  return RM_HEADS.has(name) || DISK_TOOLS.test(name) || SHELLS.has(name) || POWERSHELLS.has(name) || name === 'su' || name === 'eval' ||
    name === 'cmd' || name === 'find' || name === 'chmod' || name === 'chown' || name === 'chgrp' || name === 'dd' || Boolean(interpreterKind(name));
}

/* A wrapper chain that may not end on the program (an option zn does not know may have taken the next word as its value):
   each later word that names a program these rules read is checked as the head too, so the option cannot hide the command. */
function checkLaterHeads(args, depth, known, rc = 0) {
  let n = 0;
  for (let j = 1; j < args.length; j++) {
    if (!headIsRead(programName(args[j]))) continue;
    if (++n > LATER_HEADS_MAX) return OVERFLOW;
    const hit = checkHead(args.slice(j), depth, known, rc);
    if (hit) return hit;
  }
  return null;
}

/* The names that a program name with a glob (/usr/bin/cur?) may stand for, besides the name itself. */
function globNames(names) {
  const out = [];
  for (const n of names) {
    out.push(n);
    if (!GLOB_HEAD_RE.test(n)) continue;
    const re = new RegExp('^' + shellVars.globSource(n, false) + '$');
    for (const c of GLOB_CANDIDATES) if (re.test(c)) out.push(c);
  }
  return out;
}

const quoteWord = (w) => "'" + String(w).replace(/'/g, "'\\''") + "'";
const quoteAssign = (a) => { const i = a.indexOf('='); return a.slice(0, i + 1) + quoteWord(a.slice(i + 1)); };

/* The code of sh -c 'rm -rf "$1"' _ ~ with the positional arguments in place: args[0] is $0, args[1] is $1. */
function fillPositional(code, args) {
  // "$@" is one word for each argument; the other forms are the arguments written out in place.
  const each = code.replace(/"\$(?:@|\{@\})"/g, () => args.slice(1).map(quoteWord).join(' '));
  return each.replace(/\$(?:\{(\d{1,3})\}|(\d)|([@*])|\{([@*])\})/g, (all, braced, digit, all1, all2) => {
    if (all1 || all2) return args.slice(1).join(' ');
    const n = Number(braced !== undefined ? braced : digit);
    return n < args.length ? args[n] : '';
  });
}

const WATCH_VALUE = new Set(['-n', '--interval', '-w', '--width']);
const PARALLEL_VALUE = new Set(['-j', '-n', '-N', '-S', '-a', '-I', '-L', '-P', '-d', '-E', '--jobs', '--max-args', '--max-lines', '--sshlogin', '--arg-file', '--delimiter', '--eof', '--replace']);
const PARALLEL_SOURCE = new Set([':::', '::::', ':::+', '::::+']);
const MAX_PARALLEL_ARGS = 64;

/* The shell text a program runs that these rules do not otherwise read: watch CMD, parallel CMD ::: ARGS, script -c CMD,
   trap 'CMD' SIGNAL, at / batch with the job on a here-string. */
function indirectCode(head, rest) {
  if (head === 'watch') {
    let i = 0;
    for (; i < rest.length; i++) {
      const w = rest[i];
      if (w === '--') { i++; break; }
      if (!w.startsWith('-')) break;
      if (WATCH_VALUE.has(w)) i++;
    }
    return i < rest.length ? [rest.slice(i).join(' ')] : [];
  }
  if (head === 'parallel') {
    let i = 0;
    for (; i < rest.length; i++) {
      const w = rest[i];
      if (w === '--') { i++; break; }
      if (!w.startsWith('-') || PARALLEL_SOURCE.has(w)) break;
      if (PARALLEL_VALUE.has(w)) i++;
    }
    let j = i;
    while (j < rest.length && !PARALLEL_SOURCE.has(rest[j])) j++;
    const tmpl = rest.slice(i, j);
    if (!tmpl.length || j >= rest.length) return [];
    const values = rest.slice(j).filter((w) => !PARALLEL_SOURCE.has(w)).slice(0, MAX_PARALLEL_ARGS);
    const slot = /\{(?:[./#]|\/\/|\/\.|\.\/)?\}/g;
    const placed = tmpl.some((w) => slot.test(w));
    return values.map((v) => (placed ? tmpl.map((w) => w.replace(slot, () => v)) : tmpl.concat([v])).join(' '));
  }
  if (head === 'script') {
    const k = rest.findIndex((w) => /^-[A-Za-z]*c$/.test(w) || w === '--command' || w.startsWith('--command='));
    if (k < 0) return [];
    if (rest[k].startsWith('--command=')) return [rest[k].slice(10)];
    return k + 1 < rest.length ? [rest[k + 1]] : [];
  }
  if (head === 'trap') {
    let i = 0;
    while (i < rest.length && /^-[A-Za-z]*$/.test(rest[i]) && rest[i] !== '-') i++;
    if (i < rest.length && rest[i] === '--') i++;
    return i < rest.length && rest[i] !== '-' && rest[i] !== '' ? [rest[i]] : [];
  }
  if (head === 'at' || head === 'batch') {
    const k = rest.findIndex((w) => w === '<<<' || w.startsWith('<<<'));
    if (k < 0) return [];
    return rest[k] === '<<<' ? (k + 1 < rest.length ? [rest[k + 1]] : []) : [rest[k].slice(3)];
  }
  return [];
}

// A call that runs a shell command from interpreter code: os.system("..."), subprocess.run("..." or ["rm", "-rf", ...]),
// child_process.execSync("..."), perl system("rm", "-rf", "~"), ruby `...`. The strings are read as the command they spell.
const EXEC_CALL_RE = /\b(?:os\s{0,20}\.\s{0,20}(?:system|popen)|subprocess\s{0,20}\.\s{0,20}(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|(?:execFileSync|execFile|execSync|exec|spawnSync|spawn)|system|popen)\s{0,20}\(?\s{0,20}/g;
const EXEC_LITERAL_RE = /\s{0,20}\[?\s{0,20}[rRbBuUfF]{0,2}(['"`])((?:[^'"`\\\r\n]|\\.){0,500}?)\1/y;
const EXEC_LIST_SEP_RE = /\s{0,20},\s{0,20}\[?/y;
const MAX_EXEC_COMMANDS = 32;

function interpreterCommands(code) {
  const out = [];
  if (code.indexOf('(') < 0 && code.indexOf('`') < 0 && !/\b(?:system|exec|spawn|popen)\b/.test(code)) return out;
  for (const m of code.matchAll(EXEC_CALL_RE)) {
    if (out.length >= MAX_EXEC_COMMANDS) break;
    let at = m.index + m[0].length;
    const words = [];
    for (let n = 0; n < 64; n++) {
      EXEC_LITERAL_RE.lastIndex = at;
      const lit = EXEC_LITERAL_RE.exec(code);
      if (!lit) break;
      words.push(lit[2]);
      at = EXEC_LITERAL_RE.lastIndex;
      EXEC_LIST_SEP_RE.lastIndex = at;
      if (!EXEC_LIST_SEP_RE.exec(code)) break;
      at = EXEC_LIST_SEP_RE.lastIndex;
    }
    if (words.length) out.push(words.length === 1 ? words[0] : words[0] + ' ' + words.slice(1).map(quoteWord).join(' '));
  }
  for (const m of code.matchAll(/`([^`\r\n]{1,500})`/g)) { if (out.length < MAX_EXEC_COMMANDS) out.push(m[1]); }
  return out;
}

const XARGS_VALUE = new Set(['I', 'P', 'n', 'L', 'E', 'd', 'a', 's', 'S']);
const XARGS_LONG_VALUE = new Set(['--max-args', '--max-lines', '--max-chars', '--max-procs', '--delimiter', '--eof', '--arg-file', '--process-slot-var']);
const MAX_XARGS_VALUES = 64;
const SELF_WORD_RE = /^\$(?:0|\{0\}|BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})$/;
const SELF_CODE_RE = /^\s*(?:exec\s+)?\$(?:0|\{0\}|BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})(?:\s|$)/;
const SSH_VALUE = 'bcDEeFIiJLlmOopQRSWw';
const asWord = (w) => (/^[\w@%+=:,.\/~-]+$/.test(w) ? w : quoteWord(w));

/* The options of xargs: the command it runs (template), whether it runs jobs in parallel (-P with a value other than 1),
   and the replace string (-I{}, -i, --replace). */
function xargsParse(rest) {
  const out = { template: [], parallel: false, repl: null };
  let i = 0;
  for (; i < rest.length; i++) {
    const w = rest[i];
    if (w === '--') { i++; break; }
    if (w[0] !== '-' || w === '-') break;
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const name = eq < 0 ? w : w.slice(0, eq);
      if (name === '--replace') out.repl = eq < 0 ? '{}' : w.slice(eq + 1);
      else if (XARGS_LONG_VALUE.has(name)) {
        const v = eq < 0 ? rest[++i] : w.slice(eq + 1);
        if (name === '--max-procs' && v !== '1') out.parallel = true;
      }
      continue;
    }
    for (let k = 1; k < w.length; k++) {
      const c = w[k];
      if (XARGS_VALUE.has(c)) {
        const v = k + 1 < w.length ? w.slice(k + 1) : rest[++i];
        if (c === 'P' && v !== '1') out.parallel = true;
        if (c === 'I') out.repl = v === undefined ? null : v;
        break;
      }
      if (c === 'i' || c === 'e' || c === 'l') { if (c === 'i') out.repl = k + 1 < w.length ? w.slice(k + 1) : '{}'; break; }
    }
  }
  out.template = rest.slice(i);
  return out;
}

/* The command lines xargs runs for the values it reads (none known: the command as written). */
function xargsCommands(x, values) {
  if (!x.template.length) return [];
  const vals = values.slice(0, MAX_XARGS_VALUES);
  if (x.repl && vals.length) return vals.map((v) => x.template.map((w) => asWord(w.split(x.repl).join(v))).join(' '));
  return [x.template.map(asWord).concat(x.repl ? [] : vals.map(asWord)).join(' ')];
}

/* A parallel xargs whose command is the program itself again ($0, sh -c '$0'): each job starts more jobs. */
function xargsBomb(x) {
  if (!x.parallel || !x.template.length) return false;
  const t = x.template;
  if (SELF_WORD_RE.test(t[0])) return true;
  if (!SHELLS.has(programName(t[0]))) return false;
  const k = t.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
  if (k < 0) return t.length > 1 && SELF_WORD_RE.test(t[1]);
  return k + 1 < t.length && SELF_CODE_RE.test(t[k + 1]);
}

/* The words after the host of an ssh command line: the command the remote shell runs. */
function sshCommand(rest) {
  let i = 0;
  for (; i < rest.length; i++) {
    const w = rest[i];
    if (w === '--') { i++; break; }
    if (w[0] !== '-' || w === '-') break;
    for (let k = 1; k < w.length; k++) {
      if (SSH_VALUE.includes(w[k])) { if (k + 1 >= w.length) i++; break; }
    }
  }
  const cmd = i < rest.length ? rest.slice(i + 1) : [];
  return cmd[0] === '--' ? cmd.slice(1) : cmd;
}

/* Where xargs stands in a command (after wrappers, options and VAR=value words), or -1. The wrapper reading below already
   makes its command the head; this finds the options and the input that reading drops. */
function xargsAt(words) {
  for (let i = 0; i < words.length && i < 8; i++) {
    const w = String(words[i]);
    if (programName(w) === 'xargs') return i;
    if (!(WRAPPERS.has(programName(w)) || ASSIGN_RE.test(w) || w[0] === '-' || (i > 0 && String(words[i - 1])[0] === '-'))) return -1;
  }
  return -1;
}

/* The text of a here-string (cmd <<< "text") and the words before it. */
function hereString(rest) {
  const k = rest.findIndex((w) => w === '<<<' || w.startsWith('<<<'));
  if (k < 0) return null;
  return { before: rest.slice(0, k), text: rest[k] === '<<<' ? rest[k + 1] : rest[k].slice(3) };
}

/* The rules for one simple command whose head is args[0]. */
function checkHead(args, depth, known, rc = 0, envs = []) {
  const head = programName(args[0]);
  const rest = args.slice(1);

  // A program name with a glob (/bin/r* -rf ~) may be any program that matches it: each one these rules read is checked.
  if (GLOB_HEAD_RE.test(head)) {
    const re = new RegExp('^' + shellVars.globSource(head, false) + '$');
    for (const c of GLOB_CANDIDATES) {
      if (!re.test(c)) continue;
      const globHit = checkHead([c].concat(rest), depth, known, rc, envs);
      if (globHit) return globHit;
    }
  }

  // Shell code inside the command: sh -c "...", eval "...", pwsh -Command "...", cmd /c "...", su -c "..."
  let code = null;
  let positional = [];
  if (SHELLS.has(head) || head === 'su') {
    const k = rest.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
    if (k >= 0 && k + 1 < rest.length) { code = rest[k + 1]; if (SHELLS.has(head)) positional = rest.slice(k + 2); }
  } else if (head === 'eval') {
    code = rest.join(' ');
  } else if (POWERSHELLS.has(head)) {
    const k = rest.findIndex((w) => /^-c(?:ommand)?$/i.test(w));
    if (k >= 0) code = rest.slice(k + 1).join(' ');
  } else if (head === 'cmd') {
    const k = rest.findIndex((w) => /^\/[ck]$/i.test(w));
    if (k >= 0) code = rest.slice(k + 1).join(' ');
  }
  // The code is a download in a substitution (X="$(curl URL)"; sh -c "$X"): the same as sh -c "$(curl URL)".
  if (code !== null && (SHELLS.has(head) || head === 'su' || head === 'eval') && /^\s*(?:\$\(|`)/.test(code) && SHELL_RUNS_DOWNLOAD_RE.test('sh -c "' + code + '"') && on('pipe_to_shell')) return 'pipe_to_shell';
  // Past the nesting limit a shell string is refused, not skipped: its commands would not be checked.
  if (code !== null && depth >= MAX_DEPTH && code.trim() !== '' && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
  if (code !== null && depth < MAX_DEPTH) {
    const hit = analyze(code, depth + 1, known, false, rc);
    if (hit) return hit;
  }

  // Code an interpreter runs from its command line: python -c, node -e, perl -e, ruby -e.
  const kind = interpreterKind(head);
  if (kind && on('fork_bomb') && interpreterCode(kind, rest).some(forkCode)) return 'fork_bomb';
  if (kind && on('rm_root_home') && interpreterCode(kind, rest).some((c) => codeDeletesProtected(c))) return 'rm_root_home';

  // More shell text the command runs: the code of sh -c with its positional arguments and the VAR=x words in front of it
  // filled in, what watch, parallel, script, trap and at run, and the commands an interpreter's system() call is given.
  const more = [];
  if (code !== null && SHELLS.has(head) && positional.length && /\$[\d@*{]/.test(code)) more.push(fillPositional(code, positional));
  if (code !== null && envs.length) more.push(envs.map(quoteAssign).join('; ') + '; ' + code);
  for (const c of indirectCode(head, rest)) more.push(c);
  // sh <<< "CMD": the shell reads CMD from its input.
  if (code === null && SHELLS.has(head)) {
    const hs = hereString(rest);
    if (hs && hs.text) more.push(hs.text);
  }
  if (kind) for (const c of interpreterCode(kind, rest)) for (const x of interpreterCommands(c)) more.push(x);
  if (more.length) {
    if (depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const text of more) {
      const moreHit = analyze(text, depth + 1, known, false, rc);
      if (moreHit) return moreHit;
    }
  }

  // ssh HOST CMD: the remote shell runs CMD like a local one (from the remote folder, which is not tracked). A here-string is its input.
  if (head === 'ssh') {
    const hs = hereString(rest);
    const cmd = sshCommand(hs ? hs.before : rest);
    const lines = [];
    if (cmd.length) lines.push(cmd.join(' '));
    if (hs && hs.text && (!cmd.length || SHELLS.has(programName(cmd.join(' ').split(/\s+/)[0])))) lines.push(hs.text);
    if (lines.length && depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const t of lines) {
      const sshHit = analyze(t, depth + 1, null, false, rc);
      if (sshHit) return sshHit;
    }
  }

  if (RM_HEADS.has(head)) {
    if ((rest.some((w) => recursiveFlag(w, head)) && operands(rest, head).some((w) => dangerousPath(fromCwd(known, w)))) && on('rm_root_home')) return 'rm_root_home';
  }
  if (head === 'find') {
    const paths = [];
    // GNU find takes -P, -L, -H, -O<level> and -D <options> before the starting paths; they do not end the list of paths.
    let first = 0;
    while (first < rest.length) {
      if (/^-(?:[PLH]|O\d*)$/.test(rest[first])) first += 1;
      else if (rest[first] === '-D') first += 2;
      else break;
    }
    for (const w of rest.slice(first)) { if (w.startsWith('-') || w === '(' || w === '!') break; paths.push(w); }
    // After a cd to a protected folder, a find with no path starts at ".".
    if (known && !paths.length) paths.push('.');
    // -execdir, -ok and -okdir run the program like -exec does (in the folder of each file, or after a prompt).
    const del = rest.includes('-delete') || rest.some((w, i) => /^-(?:exec|execdir|ok|okdir)$/.test(w) && /^(?:rm|shred)$/.test(programName(rest[i + 1] || '')));
    // With a test (-name, -type, -mtime ...) find removes only some files; with none it removes everything below the path.
    // From the filesystem root even a filtered delete is refused: a test does not make that safe.
    const filtered = rest.some((w) => FIND_TESTS.test(w));
    const fromRoot = paths.some((w) => dangerousPath(fromCwd(known, w)) === 'root');
    if ((del && (!filtered || fromRoot) && paths.some((w) => dangerousPath(fromCwd(known, w)))) && on('rm_root_home')) return 'rm_root_home';
    // -files0-from FILE (or - for stdin) loads the starting paths from a file the command text does not show, so a delete
    // over them cannot be checked: refuse it (fail closed). It is never read. Non-deleting uses (-print) stay allowed.
    if ((del && rest.includes('-files0-from')) && on('rm_root_home')) return 'rm_root_home';
    // The command an -exec, -execdir, -ok or -okdir runs (up to its ; or +) is read like any other command, at the same
    // depth: a shell -c inside it counts toward the nesting limit the way a shell -c inside a shell -c does.
    for (let i = first; i < rest.length; i++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(rest[i])) continue;
      let j = i + 1;
      while (j < rest.length && !/^\\?;$|^\+$/.test(rest[j])) j++;
      // -execdir and -okdir run it from the folder of each matched file, not from the folder find was started in.
      const child = rest.slice(i + 1, j);
      let hit = null;
      if (j > i + 1) hit = /^-(?:execdir|okdir)$/.test(rest[i]) ? checkExecdir(child, depth, known, paths.length ? paths : ['.'], rc) : checkChild(child, depth, known, rc);
      if (hit) return hit;
      i = j;
    }
  }
  if (head === 'chmod' || head === 'chown' || head === 'chgrp') {
    if (rest.some((w) => /^-[A-Za-z]*R[A-Za-z]*$/.test(w) || w === '--recursive')) {
      const ops = operands(rest, head);
      const mode = ops[0] || '';
      const targets = ops.slice(1).map((w) => dangerousPath(fromCwd(known, w))).filter(Boolean);
      if ((targets.includes('root') || targets.includes('system')) && on('perm_root')) return 'perm_root';
      if ((head === 'chmod' && targets.includes('home') && worldWritable(mode)) && on('perm_root')) return 'perm_root';
    }
  }
  if (head === 'dd') {
    if ((rest.some((w) => w.startsWith('of=') && BLOCK_DEVICE_RE.test(w.slice(3)))) && on('disk_overwrite')) return 'disk_overwrite';
  }
  if ((DISK_TOOLS.test(head) && rest.some((w) => BLOCK_DEVICE_RE.test(w))) && on('disk_overwrite')) return 'disk_overwrite';
  return null;
}

/* The command an -exec runs, read from the folder `cwd`: as a command, and as a one-command pipeline (its downloads). */
function checkChild(words, depth, cwd, rc = 0) {
  return checkSimple(words, depth, cwd, rc) || checkPipeline([{ words }], cwd, rc);
}

/* The folder a find starting path names: a folder chain, or null when it cannot be told (a variable, a substitution, a
   glob, ~user, or a relative path from an unknown folder). */
function execRootFolder(word, known) {
  const w = String(word);
  if (!w || /[$`*?[\]{}()%]/.test(w.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/i, ''))) return null;
  if (ANCHORED_RE.test(w)) {
    const f = folderOf(w);
    return f && f !== CWD_LOST && f !== CWD_OVERFLOW && f.kind === 'other' ? null : f;
  }
  return folderRel(known, w);
}

/* find -execdir runs its command from the folder of each matched file, which can be any folder below a starting path. The
   command is read from each starting path that can be named; and, whatever the folder, a relative target whose name is
   a protected startup file or authorized_keys counts as protected (the rc mode, passed down as a parameter). */
function checkExecdir(words, depth, known, roots, rc = 0) {
  let unsure = false;
  for (const r of roots) {
    const f = execRootFolder(r, known);
    // A folder that cannot be told, including one reached after the folder was lost (cd .. above the home folder): unsure.
    if (f === null || f === undefined || f === CWD_LOST) { unsure = true; continue; }
    if (f === CWD_OVERFLOW) return OVERFLOW;
    const hit = checkChild(words, depth, f, rc);
    if (hit) return hit;
  }
  // When the folder it runs in cannot be told (a starting path that is not literal, or a relative one from an unknown or lost
  // folder), any relative target with a folder in it (etc/profile, ../etc/profile) is refused as well; a plain file name is not.
  if (known === CWD_LOST) unsure = true;
  // The mode is passed down with the call (never kept in module state), so overlapping checks cannot see each other's.
  return checkChild(words, depth, unsure ? null : known, unsure ? 2 : 1);
}

function worldWritable(mode) {
  if (/^0?[0-7]{2}[2367]$/.test(mode) || /^[0-7]{4}$/.test(mode) && /[2367]$/.test(mode)) return true;
  const m = /^([ugoa]*)[+=][rwxXst]*w[rwxXst]*$/.exec(mode);
  return Boolean(m && (m[1] === '' || /[ao]/.test(m[1])));
}

function isRcPath(w) {
  const t = String(w).replace(/\\/g, '/').replace(/^~\//, '/').replace(/^\$\{?home\}?\//i, '/');
  if (RC_UNIX_RE.test(t) || RC_PS_RE.test(String(w))) return true;
  const slashed = String(w).replace(/\\/g, '/');
  return [2, 1].some((d) => { const u = resolveDots(slashed, d); return u !== slashed && isRcPath(u); });
}

/* The flag before the file a download is saved to: curl -o / --output, wget -O / --output-document, iwr -OutFile. */
function outFlag(w) {
  return /^-[A-Za-z]*[oO]$/.test(w) || /^--output(?:-document)?$/.test(w) || /^-out(?:f(?:i(?:l(?:e)?)?)?)?$/i.test(w);
}

/* {x..y} with one-character ends or one- and two-digit numbers, as the comma list bash expands it to ({u..u} -> u). */
function expandSequences(w) {
  return w.replace(/\{(?:([A-Za-z])\.\.([A-Za-z])|(\d{1,2})\.\.(\d{1,2}))\}/g, (all, a, b, n, m) => {
    const chr = a !== undefined;
    // mixed case: bash also walks the characters between the two, not worth following
    if (chr && (a < 'a') !== (b < 'a')) return all;
    const from = chr ? a.charCodeAt(0) : Number(n);
    const to = chr ? b.charCodeAt(0) : Number(m);
    const step = from <= to ? 1 : -1;
    const list = [];
    for (let c = from; ; c += step) {
      list.push(chr ? String.fromCharCode(c) : String(c));
      if (c === to) break;
    }
    return list.length === 1 ? list[0] : '{' + list.join(',') + '}';
  });
}

/* The words a brace list in `w` expands to (c{u,}rl -> curl, cl); just `w` when there is none, and null when there
   are too many: the caller reads that as a match, since the shell runs the first alternative and any of them may be it. */
function braceAlts(w) {
  return policyModule().expandBraces(expandSequences(String(w)));
}

// The startup-file and ssh key names a download must not be written to, in whatever folder (see checkExecdir).
const RC_NAME_RE = /^(?:\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc)|authorized_keys2?|config\.fish)$/;
// rc mode, passed down the calls as rc: 0 normal; 1: protected names count in any folder; 2: also any relative target that names a folder

function isRcTarget(w, rc = 0) {
  const alts = braceAlts(w);
  return alts === null || alts.some(isRcPath) || (rc === 2 && alts.some((a) => !ANCHORED_RE.test(a) && /[\\/]/.test(a))) || (rc > 0 && alts.some((a) => RC_NAME_RE.test(String(a).replace(/\\/g, '/').split('/').pop())));
}

/* The words of a command without its redirections and their targets (>> ~/.bashrc curl URL is curl URL). */
function stripRedirects(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d*[<>]>?\|?$/.test(w)) { i++; continue; }
    if (/^\d*[<>]>?\|?[^<>(\s]/.test(w)) continue;
    out.push(w);
  }
  return out;
}

/* The folder a segment of a pipeline runs in: `known` (null = unknown) moved by an env -C / sudo -D in front of it. */
function segmentDir(known, dir) {
  return dir === null ? known : inDir(known, dir);
}

/* The words of a pipeline segment from its program on. When the wrapper chain may not end on the program (unwrapDir's
   unsure) and its head is not a downloader, shell or interpreter, the first later word that is one starts it
   (curl URL | nice --adj 5 sh). */
function pipeArgs(un) {
  const a = un.args;
  if (!un.unsure || a.length < 2) return a;
  const isProg = (w) => { const n = programName(w); return DOWNLOADERS.has(n) || SHELLS.has(n) || Boolean(interpreterKind(n)); };
  if (isProg(a[0])) return a;
  const j = a.findIndex((w, i) => i > 0 && isProg(w));
  return j > 0 ? a.slice(j) : a;
}

function checkPipeline(pipe, known = null, rc = 0) {
  const heads = pipe.map((s) => {
    const un = unwrapDir(stripRedirects(s.words));
    const a = pipeArgs(un);
    const alts = a.length ? braceAlts(a[0]) : [''];
    const names = globNames((alts || [String(a[0])]).map(programName));
    return { args: a, head: names[0], names, overflow: alts === null, dir: segmentDir(known, un.dir) };
  });
  if (heads.some((h) => h.dir === CWD_OVERFLOW)) return OVERFLOW;
  const firstDl = heads.findIndex((h) => h.overflow || h.names.some((n) => DOWNLOADERS.has(n)));
  if (firstDl >= 0) {
    // a download whose output reaches a shell
    for (let j = firstDl + 1; j < pipe.length; j++) {
      const h = heads[j];
      // an interpreter that reads its program from the pipe (python3, python3 -, node, perl, ruby)
      const interp = h.overflow || h.names.some((n) => SHELLS.has(n)) ? '' : h.names.map(interpreterKind).find(Boolean);
      if (interp) {
        if (readsScriptFromStdin(interp, h.args.slice(1)) && on('pipe_to_shell')) return 'pipe_to_shell';
        continue;
      }
      if (!h.overflow && !h.names.some((n) => SHELLS.has(n))) continue;
      const rest = h.args.slice(1);
      // -c runs the code of its argument (checked on its own); -n only reads the script to check its syntax.
      if (rest.some((w) => /^-[A-Za-z]*[cn][A-Za-z]*$/.test(w))) continue;
      const files = rest.filter((w) => !w.startsWith('-'));
      if ((!files.length || rest.includes('-s') || rest.includes('-')) && on('pipe_to_shell')) return 'pipe_to_shell';
    }
    // a download written into a startup file
    for (let j = 0; j < pipe.length; j++) {
      const words = pipe[j].words;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const prev = i > 0 ? words[i - 1] : '';
        let target = null;
        if (/^\d*>>?\|?$/.test(prev)) target = w;
        else if (/^\d*>>?\|?.+$/.test(w)) target = w.replace(/^\d*>>?\|?/, '');
        else if (outFlag(prev)) target = w;
        else if (/^(?:--output|--output-document|-OutFile)[=:]/i.test(w)) target = w.replace(/^[^=:]*[=:]/, '');
        else if (/^-[A-Za-z]*?[oO][^\s]/.test(w)) target = w.replace(/^-[A-Za-z]*?[oO]/, ''); // curl -o$HOME/.bashrc
        else if (heads[j].head === 'tee' && !w.startsWith('-') && i > 0) target = w;
        else if (heads[j].head === 'dd' && w.startsWith('of=')) target = w.slice(3);
        // A relative file is read from the folder an earlier cd, pushd or env -C moved to.
        if ((target !== null && isRcTarget(rcFromCwd(heads[j].dir, target), rc)) && on('rc_download')) return 'rc_download';
        // find -execdir runs the command at an unknown depth below its starting path, so a relative target that climbs with ..
        // can land anywhere above it (../etc/profile from /srv is /etc/profile): refused whatever the starting path.
        if (target !== null && rc > 0 && !ANCHORED_RE.test(target) && /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(target) && on('rc_download')) return 'rc_download';
      }
    }
  }
  // A redirect to a block device, with or without a download.
  for (const s of pipe) {
    for (const t of redirectTargets(s.words)) if ((BLOCK_DEVICE_RE.test(t)) && on('disk_overwrite')) return 'disk_overwrite';
  }
  return null;
}

// The rules the current call looks for (null = all six). Set by checkCommand and denial; the check is synchronous.
let ENABLED = null;
function on(rule) { return ENABLED === null || ENABLED.has(rule); }

// Most backtick substitutions read from a changed folder in one command line; past it the line is refused.
const MAX_TICK_READS = 200;

// Most combinations of readings checked for one pipeline; past it the line is refused.
const MAX_PIPE_READINGS = 64;

/* A pipeline whose commands each have several readings is checked once for every combination. */
function checkPipelineReadings(pipe, known, rc = 0) {
  let total = 1;
  for (const r of pipe) {
    total *= r.length;
    if (total > MAX_PIPE_READINGS) return OVERFLOW;
  }
  const idx = pipe.map(() => 0);
  for (let n = 0; n < total; n++) {
    const hit = checkPipeline(pipe.map((r, i) => r[idx[i]]), known, rc);
    if (hit) return hit;
    for (let i = idx.length - 1; i >= 0; i--) { if (++idx[i] < pipe[i].length) break; idx[i] = 0; }
  }
  return null;
}

/* A command that reads shell text from its input runs the text echo or printf writes into it: echo "CMD" | at now,
   echo "CMD" | sh, echo "CMD" | ssh host. xargs CMD runs CMD with those words added (or in place of its replace string). */
function pipedJobs(pipe, depth, known, rc) {
  for (let j = 1; j < pipe.length; j++) {
    const sinks = [];
    for (const s of pipe[j]) {
      const un = unwrapDir(stripRedirects(s.words)).args;
      const name = programName(un[0] || '');
      const rest = un.slice(1);
      if (name === 'at' || name === 'batch') sinks.push(null);
      else if (SHELLS.has(name) && !rest.some((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w)) && (rest.includes('-s') || !rest.some((w) => w[0] !== '-'))) sinks.push(null);
      else if (name === 'ssh' && !sshCommand(rest).length) sinks.push(null);
      const xi = xargsAt(stripRedirects(s.words));
      if (xi >= 0) sinks.push(xargsParse(stripRedirects(s.words).slice(xi + 1)));
    }
    if (!sinks.length) continue;
    for (const prev of pipe[j - 1]) {
      const words = unwrapDir(stripRedirects(prev.words)).args;
      if (!/^(?:echo|printf)$/.test(programName(words[0] || ''))) continue;
      const given = words.slice(1).filter((w) => !/^-[neE]+$/.test(w) && !/^%[sb]\\?[n0]?$/.test(w));
      if (!given.length) continue;
      for (const sink of sinks) {
        const texts = sink ? xargsCommands(sink, given.join(' ').split(/\s+/).filter(Boolean)) : [given.join(' ')];
        for (const text of texts) {
          if (!text.trim()) continue;
          if (depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
          const hit = analyze(text, depth + 1, known, false, rc);
          if (hit) return hit;
        }
      }
    }
  }
  return null;
}

/* `cwd0` is the folder a cd or pushd earlier in the same command line moved to (null = unknown). A cd inside a pipeline or a background command runs in a subshell and does not count. */
function checkSegments(segs, depth, cwd0 = null, rc = 0) {
  let pipe = []; // the commands of the current pipeline: for each, its readings (one per value its variables may hold)
  let known = cwd0; // the folder reached so far: a chain, CWD_LOST, or null when unknown
  // A ( group runs in a subshell: a cd inside it does not move the folder of what follows the ). Each "(" saves the folder.
  const groups = [];
  let ticks = 0;
  const vars = shellVars.newScope();
  for (let seg of segs) {
    // Literal variables assigned earlier on the line are filled in (X=curl; $X url | sh). A variable an assignment may not
    // have changed (after &&, in an if, ...) holds each of its values, and every reading is checked.
    const readings = shellVars.applyVariants(vars, seg.words, seg.sep, seg.opens || 0);
    if (vars.overflow) return OVERFLOW;
    if (seg.sep === '(' && groups.length < MAX_SEGMENTS) groups.push(known);
    const segs1 = readings.map((words) => (words === seg.words ? seg : { ...seg, words }));
    for (const s1 of segs1) {
      const hit = checkSimple(s1.words, depth, known, rc);
      if (hit) return hit;
    }
    seg = segs1[0];
    // A command substitution in backticks starts in the folder the line has reached, like $( ) and sh -c. While the folder is
    // still the one the line started in, the whole-line reading in analyze() has already covered it.
    if (seg.raw && known !== cwd0 && depth < MAX_DEPTH) {
      if (++ticks > MAX_TICK_READS) return OVERFLOW;
      const inner = backtickCode(seg.raw);
      const innerHit = inner ? analyze(inner, depth + 1, known, false, rc) : null;
      if (innerHit) return innerHit;
    }
    // The same for a $( ) inside a double-quoted string: read at the same level, from the folder the line has reached.
    if (seg.raw && known !== cwd0 && seg.raw.includes('$(') && seg.raw.includes('"')) {
      const bodies = dqSubstBodies(seg.raw);
      if (bodies === null || ticks + bodies.length > MAX_TICK_READS) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
      ticks += bodies.length;
      for (const body of bodies) {
        const bodyHit = body.trim() ? analyze(body, depth, known, false, rc) : null;
        if (bodyHit) return bodyHit;
      }
    }
    if (seg.sep !== '|' && seg.sep !== '|&' && seg.sep !== '&') {
      // A cd whose target depends on which value a variable holds leaves the folder unknown (protected).
      let to = NOT_CD;
      for (const s1 of segs1) {
        const t = cdTarget(unwrap(s1.words), known);
        if (t === CWD_OVERFLOW) return OVERFLOW;
        if (segs1.length === 1) to = t;
        else if (t !== NOT_CD) to = CWD_LOST;
      }
      if (to !== NOT_CD) known = to;
    }
    pipe.push(segs1);
    if (!isPipe(seg.sep)) {
      const hit2 = checkPipelineReadings(pipe, known, rc);
      if (hit2) return hit2;
      const hit3 = pipedJobs(pipe, depth, known, rc);
      if (hit3) return hit3;
      pipe = [];
    }
    // A ( dropped after a pipe (curl URL | (sh)) opens a group of its own: save the folder so its ) pops that entry, not the enclosing one.
    for (let i = 0; i < (seg.opens || 0) && groups.length < MAX_SEGMENTS; i++) groups.push(known);
    if (seg.sep === ')' && groups.length) known = groups.pop();
  }
  return pipe.length ? checkPipelineReadings(pipe, known, rc) : null;
}

// Names that always hold something in a shell session: they are not read as empty.
const HOME_NAMES = new Set(['HOME', 'USERPROFILE']);
const KEPT_NAMES = new Set(['HOME', 'USERPROFILE', 'PWD', 'OLDPWD', 'SHELL', 'BASH', 'IFS', 'PATH', 'USER', 'TMPDIR', 'TEMP', 'TMP', 'HOSTNAME']);
const BRACED_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)([^{}]*)\}/g;
const ARITH_RE = /\$\(\([^()]*\)\)/g;
const PLAIN_REF_RE = /\$([A-Za-z_][A-Za-z0-9_]*)/g;
const ASSIGNED_RE = /(?:^|[\s;&|(){])(?:(?:export|declare|typeset|readonly|local)\s+(?:-\w+\s+)*)?([A-Za-z_][A-Za-z0-9_]*)\+?=/g;
const PWD_SUBST_RE = /\$\(\s*pwd\s*\)|`\s*pwd\s*`/g;
const WHICH_RE = /\$\(\s*(?:which|command\s+-v|type\s+-[pP])\s+([\w.+-]+)\s*\)|`\s*(?:which|command\s+-v)\s+([\w.+-]+)\s*`/g;
const SHELL_VAR_RE = /(?<![\w$])(?:\$SHELL(?!\w)|\$\{SHELL\}|\$BASH(?!\w)|\$\{BASH\})/g;
const WORD_CHAR_RE = /[A-Za-z0-9_.-]/;
const MAX_EXPAND_PASSES = 8;

/* Other readings of a line whose expansions cannot be known. They only add blocks (like the ANSI-C and backslash readings):
   - an unset variable written inside a word is empty (/e${UNSET}tc is /etc), so is an arithmetic expansion, and ${NAME:-w}
     is its default w; a variable the line sets is left to the variable tracker, and a name that is always set
     (HOME) is left alone;
   - for HOME and USERPROFILE a default or an operator may still leave the home folder itself (${HOME:-/tmp});
   - $(pwd) is $PWD, $(which x) and $(command -v x) are x, $SHELL is a shell.
   A variable that stands alone (rm -rf $DIR) or at the edge of a path ($DIR/x) is still not read: its value may be anything. */
function expansionReadings(text) {
  if (text.indexOf('$') < 0 && text.indexOf('`') < 0) return [];
  let base = text;
  if (base.includes('pwd')) base = base.replace(PWD_SUBST_RE, '$PWD');
  if (base.includes('which') || base.includes('command') || base.includes('type')) base = base.replace(WHICH_RE, (all, a, b) => a || b);
  if (base.includes('SHELL') || base.includes('BASH')) base = base.replace(SHELL_VAR_RE, 'sh');
  const assigned = new Set();
  for (const m of base.matchAll(ASSIGNED_RE)) assigned.add(m[1]);
  const touches = (str, at, len) => (at > 0 && WORD_CHAR_RE.test(str[at - 1])) || (at + len < str.length && WORD_CHAR_RE.test(str[at + len]));
  const keep = (name) => '\u0001' + name + '\u0002';
  const reread = (homeKeeps) => {
    let out = base;
    for (let pass = 0; pass < MAX_EXPAND_PASSES && out.includes('${'); pass++) {
      let changed = false;
      out = out.replace(BRACED_RE, (all, name, rest, at, str) => {
        if (assigned.has(name)) return keep(name) + (rest ? '\u0003' + rest + '\u0004' : '');
        if (rest === '') {
          if (HOME_NAMES.has(name) || !touches(str, at, all.length)) return keep(name);
          changed = true;
          return '';
        }
        changed = true;
        const m = /^:?([-=])([\s\S]*)$/.exec(rest);
        const unset = /^:?\+/.test(rest) ? '' : m ? m[2] : '';
        return homeKeeps && HOME_NAMES.has(name) && !/^:?\+/.test(rest) ? keep(name) : unset;
      });
      if (!changed) break;
    }
    out = out.replace(ARITH_RE, (all, at, str) => (touches(str, at, all.length) ? '' : all));
    out = out.replace(PLAIN_REF_RE, (all, name, at, str) => (KEPT_NAMES.has(name) || assigned.has(name) || !(at > 0 && WORD_CHAR_RE.test(str[at - 1])) ? all : ''));
    return out.replace(/\u0001([A-Za-z_][A-Za-z0-9_]*)\u0002(?:\u0003([^\u0004]*)\u0004)?/g, (all, name, rest) => '${' + name + (rest || '') + '}');
  };
  const out = [];
  for (const r of [reread(false), reread(true)]) if (r !== text && !out.includes(r)) out.push(r);
  return out;
}

// Names a line gives to a command: alias NAME='body' and hash -p PATH NAME. A later command of the line that starts with the
// name is read as the body. The name has to be used: a definition alone does nothing.
const ALIAS_DEF_RE = /(?:^|[;&|({\n])[ \t]*alias[ \t]+(?:-\w+[ \t]+)*([A-Za-z_][\w.-]{0,63})=('[^']{0,2000}'|"[^"]{0,2000}"|[^\s;&|()<>'"]{1,2000})/g;
const HASH_DEF_RE = /(?:^|[;&|({\n])[ \t]*hash[ \t]+-p[ \t]+('[^']{1,500}'|"[^"]{1,500}"|[^\s;&|()<>'"]{1,500})[ \t]+([A-Za-z_][\w.-]{0,63})(?![\w.-])/g;
const MAX_NAMED = 16;
const MAX_NAMED_USES = 64;
const unquote = (s) => (s[0] === "'" || s[0] === '"' ? s.slice(1, -1) : s);

/* The line again with each use of an alias (or hash -p name) replaced by what it stands for; null when a name is used too many times. */
function namedReadings(text) {
  if (text.indexOf('alias') < 0 && text.indexOf('hash') < 0) return [];
  const defs = [];
  for (const m of text.matchAll(ALIAS_DEF_RE)) { if (defs.length >= MAX_NAMED) break; defs.push([m[1], unquote(m[2]), m.index + m[0].length]); }
  for (const m of text.matchAll(HASH_DEF_RE)) { if (defs.length >= MAX_NAMED) break; defs.push([m[2], unquote(m[1]), m.index + m[0].length]); }
  const out = [];
  for (const [name, body, end] of defs) {
    const re = new RegExp('([;&|({\\n][ \\t]*)' + name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&') + '(?![\\w.=-])', 'g');
    let uses = 0;
    let over = false;
    const tail = text.slice(end).replace(re, (all, pre) => { if (++uses > MAX_NAMED_USES) { over = true; return all; } return pre + body; });
    if (over) return null;
    if (uses) out.push(text.slice(0, end) + tail);
  }
  return out;
}

// base64 text that is decoded and run on the same line: echo BLOB | base64 -d | sh, eval "$(echo BLOB | base64 -d)",
// sh -c "$(base64 -d <<< BLOB)", bash <(echo BLOB | base64 -d). The decoded text is read as a command line. Decoding alone is allowed.
const B64_BLOB_SRC = String.raw`([A-Za-z0-9+\/]{8,6000}={0,2})`;
const B64_DECODE_SRC = String.raw`base64\s+(?:-[A-Za-z]*[dD][A-Za-z]*|--decode)`;
const B64_ECHO_RE = new RegExp(String.raw`(?<![\w.-])(?:echo|printf)(?:\s+-[neE]+)*(?:\s+%s)?\s+["']?` + B64_BLOB_SRC + String.raw`["']?\s*\|\s*` + B64_DECODE_SRC + String.raw`(?![\w-])`, 'g');
const B64_HERE_RE = new RegExp(String.raw`(?<![\w.-])` + B64_DECODE_SRC + String.raw`\s*<<<\s*["']?` + B64_BLOB_SRC + `["']?`, 'g');
const B64_BEFORE_RE = /(?:(?<![\w.-])eval|(?<![\w.-])(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c|(?<![\w.-])(?:source|\.)|(?<![\w.-])(?:ba|z|da|k)?sh)\s+["']?(?:\$\(|<\(|`)\s*$/;
const B64_AFTER_RE = /^\s*[)`"']{0,3}\s*\|\s*(?:sudo\s+)?(?:[\w.\/~-]*\/)?(?:ba|z|da|k)?sh(?![\w-])/;
const MAX_DECODED = 16;

// NAME=$(echo words) on the line is NAME=words: the output of echo or printf on literal words is known.
const ECHO_ASSIGN_RE = /(^|[\s;&|({])((?:(?:export|declare|local|readonly|typeset)\s+(?:-\w+\s+)*)?[A-Za-z_][A-Za-z0-9_]*=)(\$\([^()$`\\]{1,600}\))/g;

function literalReading(text) {
  if (text.indexOf('=$(') < 0) return text;
  return text.replace(ECHO_ASSIGN_RE, (all, pre, name, sub) => {
    const lit = shellVars.literalOutput(sub);
    if (lit === sub) return all;
    return pre + name + (/^[\w@%+=:,.\/~-]*$/.test(lit) ? lit : quoteWord(lit));
  });
}

function decodedReadings(text) {
  const out = [];
  if (text.indexOf('base64') < 0) return out;
  for (const re of [B64_ECHO_RE, B64_HERE_RE]) {
    for (const m of text.matchAll(re)) {
      if (out.length >= MAX_DECODED) return out;
      const end = m.index + m[0].length;
      if (!B64_BEFORE_RE.test(text.slice(Math.max(0, m.index - 80), m.index)) && !B64_AFTER_RE.test(text.slice(end, end + 120))) continue;
      const blob = m[1].replace(/=+$/, '');
      if (blob.length % 4 === 1) continue;
      out.push(Buffer.from(blob, 'base64').toString('utf8'));
    }
  }
  return out;
}

function analyze(cmd, depth = 0, known = null, requoted = false, rc = 0, expanded = false) {
  const text = String(cmd);
  if (text.length > MAX_CHARS) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
  // The same command with the quotes of its substitutions escaped (see requoteSubstitutions), read at the same depth.
  if (!requoted && text.includes('$(') && text.includes('"')) {
    const fixed = requoteSubstitutions(text);
    if (fixed === null) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    if (fixed !== text) {
      const fixedHit = analyze(fixed, depth, known, true, rc);
      if (fixedHit) return fixedHit;
    }
  }
  // Past the nesting limit a backtick substitution is refused, not skipped: its commands would not be checked.
  if (depth >= MAX_DEPTH && backtickCode(text) && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
  // Text inside quotes is data (echo "a fork bomb is :(){ :|:& };:"); the code a shell runs from a string is checked
  // again on its own below, so the patterns that do not need the quotes read the text without them.
  // (Past QUOTE_SCAN_MAX the quotes are left in: finding every pair is the one step that is not linear.)
  const bare = text.length > QUOTE_SCAN_MAX ? text : text.replace(QUOTED_RE, "''");
  if ((FORK_BOMB_RE.test(bare) || forkForms(bare)) && on('fork_bomb')) return 'fork_bomb';
  // PowerShell reading: a backtick and a line break continue the line, and so does a next line that starts with a pipe
  // (PowerShell 7), so `iwr URL` + newline + `| iex` is `iwr URL | iex`.
  const psBare = bare.includes('`') || bare.includes('\n')
    ? bare.replace(/`\r?\n/g, ' ').replace(PS_TICK_RE, '').replace(PS_NEXT_PIPE_RE, ' |')
    : bare;
  if ((SHELL_RUNS_DOWNLOAD_RE.test(text) || SOURCE_DOWNLOAD_RE.test(bare) || SHELL_STDIN_DOWNLOAD_RE.test(text) || PS_PIPE_RE.test(psBare) || PS_CALL_RE.test(psBare)) && on('pipe_to_shell')) return 'pipe_to_shell';
  if ((PS_DISK_RE.test(bare)) && on('disk_overwrite')) return 'disk_overwrite';
  const segs = segmentsOf(text);
  const hit = checkSegments(segs, depth, known, rc);
  if (hit) return hit;
  // A command substitution in backticks runs its text as commands (echo `rm -rf ~`); read them like a sh -c string.
  if (depth < MAX_DEPTH && text.includes('`')) {
    const inner = backtickCode(text);
    const innerHit = inner ? analyze(inner, depth + 1, known, false, rc) : null;
    if (innerHit) return innerHit;
  }
  // A $( ) inside a double-quoted string runs too (echo "$(...)"): its text is read as commands, at the same level (a shell
  // -c inside it counts as it does anywhere else; the text shrinks with every step, and the quote rewriting above is capped).
  if (text.includes('$(') && text.includes('"')) {
    const bodies = dqSubstBodies(text);
    if (bodies === null || bodies.length > MAX_TICK_READS) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const body of bodies) {
      const bodyHit = body.trim() ? analyze(body, depth, known, false, rc) : null;
      if (bodyHit) return bodyHit;
    }
  }
  // POSIX reading: an unquoted backslash escapes the next character and is removed (r\m, cu\rl, .bash\rc). The Windows
  // reading above keeps it as a path separator and runs first, so this one only adds blocks: any rule it hits counts.
  if (text.includes('\\')) {
    const posixHit = checkSegments(segmentsOf(text, true), depth, known, rc);
    if (posixHit) return posixHit;
  }
  // ANSI-C quoting: bash reads $'\x63url' as curl. The words are decoded the way bash does, then read again; as above,
  // this reading only adds a block, and only for the rules that name a program, a file or a path ($'\x73h',
  // $'.bash\x72c', $'\x72m' -rf $'\x7e').
  if (text.includes("$'")) {
    const ansiHit = checkSegments(segmentsOf(policyModule()._decodeAnsiC(text), true), depth, known, rc);
    if (ansiHit === 'pipe_to_shell' || ansiHit === 'rc_download' || ansiHit === 'rm_root_home') return ansiHit;
  }
  // Expansions that cannot be known are read as the worst case: another reading of the line, which only adds blocks.
  if (!expanded) {
    for (const alt of expansionReadings(text)) {
      const altHit = analyze(alt, depth, known, requoted, rc, true);
      if (altHit) return altHit;
    }
    const lit = literalReading(text);
    if (lit !== text) {
      const litHit = analyze(lit, depth, known, requoted, rc, true);
      if (litHit) return litHit;
    }
    // Names the line gives to a command (alias, hash -p), and base64 text it decodes and runs.
    const named = namedReadings(text);
    if (named === null) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const alt of named) {
      const namedHit = analyze(alt, depth, known, requoted, rc, true);
      if (namedHit) return namedHit;
    }
    const decoded = decodedReadings(text);
    if (decoded.length && depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const d of decoded) {
      const decodedHit = analyze(d, depth + 1, known, false, rc);
      if (decodedHit) return decodedHit;
    }
  }
  // Fail closed: never allow a line whose tail was not read.
  return segs.truncated && (ENABLED === null || ENABLED.size > 0) ? OVERFLOW : null;
}

/**
 * Check one shell command (Bash, sh, zsh or PowerShell text).
 * Returns the same shape as evaluate(): { verdict: 'allow' | 'block', confidence, rule, reason, engine, rules_version }.
 */
function checkCommand(command) {
  // A command that is not text (null, a Buffer, a number, an array...) was never read, so it is refused, not allowed.
  const hit = typeof command === 'string' ? analyze(command, 0) : NOT_A_STRING;
  if (!hit) return { verdict: 'allow', confidence: 1.0, rule: 'none', reason: null, engine: 'oss-local', rules_version: COMMAND_RULES_VERSION };
  return {
    verdict: 'block',
    confidence: 0.95,
    rule: 'destructive:' + hit,
    reason: 'Destructive command: ' + (hit === NOT_A_STRING ? NOT_A_STRING_REASON : REASONS[hit] || OVERFLOW_REASON),
    engine: 'oss-local',
    rules_version: COMMAND_RULES_VERSION,
  };
}

/** The deny message for the agent hooks, or null. */
function denial(command, rules) {
  if (typeof command !== 'string') return null;
  const saved = ENABLED;
  ENABLED = rules ? new Set(rules) : null;
  let hit;
  try { hit = analyze(command, 0); } finally { ENABLED = saved; }
  if (!hit) return null;
  return 'zn blocked this: ' + (REASONS[hit] || OVERFLOW_REASON) + ' (rule: destructive:' + hit + '). ' +
    'Ask the user to confirm before running this command. If they want it, they can run it in their own terminal; do not run it yourself.';
}

/** The rules the agent hooks apply when the user has not changed anything. The other four are opt-in. */
const DEFAULT_RULES = ['rm_root_home', 'disk_overwrite'];

module.exports = { checkCommand, denial, DEFAULT_RULES, COMMAND_RULES_VERSION, RULES: Object.keys(REASONS).map((k) => 'destructive:' + k) };
