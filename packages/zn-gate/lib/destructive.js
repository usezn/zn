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

const COMMAND_RULES_VERSION = '2026-12-12.63';

const REASONS = {
  rm_root_home: 'it deletes the home folder, the filesystem root or a system folder, recursively',
  pipe_to_shell: 'it downloads a script and runs it without anyone reading it first',
  disk_overwrite: 'it writes to or formats a disk device',
  perm_root: 'it changes permissions or owners across the whole filesystem or a system folder',
  fork_bomb: 'it is a fork bomb, which freezes the machine',
  rc_download: 'it writes downloaded content into a shell startup file, which runs in every new terminal',
};

const MAX_DEPTH = 3;
// Same limit as the policy's own tokenizer: enough simple commands for any text under the shell scan cap.
const MAX_SEGMENTS = 50000;
const OVERFLOW = 'too_many_commands';
const OVERFLOW_REASON = 'it has more commands than can be checked, so it is refused rather than guessed at';
const MAX_CHARS = 200 * 1024;
const QUOTE_SCAN_MAX = 20000;

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const shellVars = require('./shell-vars');
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'rbash']);
const POWERSHELLS = new Set(['pwsh', 'pwsh-preview', 'powershell']);
const DOWNLOADERS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'aria2c', 'fetch']);
const RM_HEADS = new Set(['rm', 'remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const CMD_HEADS = new Set(['rd', 'rmdir', 'del', 'erase']);
const DISK_TOOLS = /^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|shred|blkdiscard|losetup)$/;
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
// 1.18.0 backport: the block-device test is the plain pattern (the glob reading came later).
const isBlockDevice = (w) => BLOCK_DEVICE_RE.test(w.startsWith('/') ? resolveDots(w.replace(/\/{2,}/g, '/')) : w);
// Programs that print their words or only look at them: a later word that names rm here is text, not a command.
// (1.18.0 backport: the table the fix reads; same list as in later versions.)
const TEXT_HEADS = new Set(['echo', 'printf', 'cat', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'man', 'which', 'whereis', 'type', 'ls', 'head', 'tail',
  'less', 'more', 'wc', 'diff', 'sort', 'uniq', 'tee', 'touch', 'mkdir', 'cp', 'mv', 'ln', 'git', 'npm', 'npx', 'yarn', 'pnpm', 'pip', 'pip3',
  'cargo', 'make', 'apt', 'apt-get', 'dpkg', 'brew', 'sed', 'awk', 'test', '[', 'read', 'alias', 'stat', 'file', 'realpath', 'basename', 'dirname']);
const RC_UNIX_RE = /\/\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc)$|\/fish\/config\.fish$|^\/etc\/(?:profile|bash\.bashrc|zshrc|zsh\/zshrc|environment)$|^\/etc\/profile\.d\//;
const RC_PS_RE = /^\$profile(?:\.\w+)?$|(?:^|[\\/])(?:microsoft\.powershell_)?profile\.ps1$/i;

const QUOTED_RE = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const FORK_BOMB_RE = /(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1(?!\w)/;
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
function segmentsOf(cmd, posix = false) {
  const { scanFirstCommand } = policyModule();
  // 2>&1 and &> are redirections, not the control operator &.
  // A drive root C:\ before a space is a path, not an escaped space.
  let rest = String(cmd).replace(/(\d*[<>]+)&(\d+|-)/g, '$1_$2').replace(/&>>?/g, '>').replace(/(^|[\s"'])([A-Za-z]:)\\(?=\s|$)/g, '$1$2/');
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
    // dq: the text again when it may hold a double-quoted $NAME (read by prefixScope).
    const entry = { words: scan.words.map((w) => w.text), sep, raw: raw.includes('`') ? raw : '', dq: raw.includes('"') && raw.includes('$') ? raw : '', opens: 0 };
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

const PWD_WORD_RE = /^(?:\$PWD|\$\{PWD\}|~\+)(?=[\\/]|$)/;
const OLDPWD_WORD_RE = /^(?:\$OLDPWD|\$\{OLDPWD\}|~-)(?=[\\/]|$)/;
const WHOLE_FOLDER_RE = /^[\\/]*(?:\*|\.\*|\.)?[\\/]*$/;

/* The working folder written by name ($PWD, ${PWD}, ~+) is the folder the line has reached, so it is read like "."; when that
   folder is not known the word stays as written (as "." does). The previous folder ($OLDPWD, ~-) is not tracked: the folder
   itself (or all of it) is read as the root, a path below it stays as written. Null when the word is neither. */
function namedFolder(cwd, w) {
  let m = PWD_WORD_RE.exec(w);
  if (m) return cwd ? fromCwd(cwd, '.' + w.slice(m[0].length)) : null;
  m = OLDPWD_WORD_RE.exec(w);
  if (m) return WHOLE_FOLDER_RE.test(w.slice(m[0].length)) ? '/' : null;
  return null;
}

/* A word read from the folder `cwd`: relative words are joined to it, anchored words are kept. Only as many trailing
   segments of the folder as the word's ".." can reach (plus four) are written out: a protected folder is at most three
   segments deep, so the rest cannot change the answer. */
function fromCwd(cwd, word) {
  const w = String(word);
  const named = namedFolder(cwd, w);
  if (named !== null) return named;
  if (!cwd || !w || ANCHORED_RE.test(w)) return w;
  if (cwd === CWD_LOST) return '/';
  const ups = w.split(/[\\/]/).filter((s) => s === '..').length;
  return folderText(cwd, ups + 4) + '/' + w;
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
      if (ASSIGN_RE.test(w) || SHELL_KEYWORDS.has(w)) i++;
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
        if (!f.startsWith('-')) continue;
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
  return { args: args.slice(i), dir: dirs.length ? dirs : null, splits, splitTail: splitEnd >= 0 ? args.slice(splitEnd) : [], overflow, unsure: chain.unsure, all: first >= 0 ? args.slice(first) : args };
}

/* The words of a command after wrappers and shell keywords. */
function unwrap(args) { return unwrapDir(args).args; }

/* Resolves "." and ".." segments lexically (no filesystem) for a path that starts at a known point: "/", a drive, or a home word.
   A ".." above "/" or a drive root stays there; a ".." that steps out of the home folder names its parent. Relative paths are left alone. */
function resolveDots(t) {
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
    else if (home) return '/home';
  }
  return anchor + out.join('/');
}

/* The dangerous path a word names, as 'root', 'home' or 'system', or ''. */
const TILDE_USER_RE = /^~([A-Za-z_][A-Za-z0-9_.-]*)(?=\/|$)/;

function dangerousPath(word) {
  let t = String(word).replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (!t) return '';
  // ~user is that user's home folder (~root is /root), as ~ is the home folder.
  const tilde = TILDE_USER_RE.exec(t);
  if (tilde) t = (tilde[1] === 'root' ? '/root' : '/home/' + tilde[1]) + t.slice(tilde[0].length);
  t = resolveDots(t);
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
  // The same Windows drive seen from WSL as /mnt/<letter> (the mount is case-insensitive, like the drive).
  if (/^\/mnt\/[A-Za-z]$/.test(t)) return 'root';
  if (/^\/mnt\/[A-Za-z]\/(?:windows|windows\/system32|users|program files|program files \(x86\)|programdata)$/i.test(t)) return 'system';
  if (/^\/mnt\/[A-Za-z]\/users\/[^/*]+$/i.test(t)) return 'home';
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

/* Redirect targets made by a command substitution, read whole.
   The word scanner ends a word at the first ( or ), so for > $(echo /dev)/sda it sees only the $. These helpers read the
   target on the raw text instead, to its end: $( ) with nesting, backticks, quotes and ${ } are honoured, and text after
   the closing parenthesis belongs to the same target. The target is unknown (the substitution decides it), so it is read
   as every device its text can name: each word of the substitution, with the literal text around it. A substitution
   that is not closed is read to the end of the line. */
const SUBST_MAX_NEST = 8;
const SUBST_MAX_CANDIDATES = 4096;
const SUBST_WORD_STOP = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '<', '>', '(', ')']);

/* Index of the ) that closes a ( whose body starts at i, or -1 (not closed, or nested too deep to read). */
function substSkipParen(s, i, nest) {
  if (nest > SUBST_MAX_NEST) return -1;
  let depth = 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '"') { const j = substSkipDouble(s, i + 1, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '`') { const j = substSkipTick(s, i + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '$' && s[i + 1] === '{') { const j = substSkipBrace(s, i + 2, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}
/* Index of the closing " of a double-quoted string whose body starts at i, or -1. */
function substSkipDouble(s, i, nest) {
  if (nest > SUBST_MAX_NEST) return -1;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '"') return i;
    if (c === '`') { const j = substSkipTick(s, i + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '$' && s[i + 1] === '(') { const j = substSkipParen(s, i + 2, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '$' && s[i + 1] === '{') { const j = substSkipBrace(s, i + 2, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    i++;
  }
  return -1;
}
/* Index of the closing backtick of a substitution whose body starts at i, or -1. */
function substSkipTick(s, i) {
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === '`') return i;
    i++;
  }
  return -1;
}
/* Index of the } that closes a ${ whose body starts at i, or -1. */
function substSkipBrace(s, i, nest) {
  if (nest > SUBST_MAX_NEST) return -1;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '"') { const j = substSkipDouble(s, i + 1, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '`') { const j = substSkipTick(s, i + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '$' && s[i + 1] === '(') { const j = substSkipParen(s, i + 2, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '$' && s[i + 1] === '{') { const j = substSkipBrace(s, i + 2, nest + 1); if (j < 0) return -1; i = j + 1; continue; }
    if (c === '}') return i;
    i++;
  }
  return -1;
}

/* Command substitutions written inside double quotes ("$(...)") run their text as commands, but the word scanner reads
   them as plain text. This reads the text of each one, so analyze() can check it like a command of its own (the same
   decision applies to the whole line). Returns { bodies, unread }: `bodies` are the texts to check, each led by the
   assignments and cd commands that came before it on the line (a variable set earlier is filled in), and `unread` is
   true when a substitution is not closed, is nested too deep, or the line has read more than QS_MAX_BODIES bodies or
   QS_MAX_TEXT characters of them (one budget for the whole command line, nested readings included): the line is then
   refused. */
const QS_MAX_BODIES = 200; // the same limit as MAX_TICK_READS (backtick bodies read after a changed folder)
const QS_MAX_TEXT = 256 * 1024; // the same limit as the text a variable substitution may add (shell-vars MAX_EXPANDED)
// The budget of the command line being checked (set by checkCommand and denial; null = a fresh one per reading).
let qsBudget = null;

function qsTake(len) {
  if (!qsBudget) qsBudget = { bodies: 0, chars: 0 };
  qsBudget.bodies += 1;
  qsBudget.chars += len;
  return qsBudget.bodies <= QS_MAX_BODIES && qsBudget.chars <= QS_MAX_TEXT;
}
const QS_PRIOR_RE = /^(?:(?:export|declare|local|readonly|typeset)\s+)?[A-Za-z_][A-Za-z0-9_]*=|^cd(?:\s|$)/;
const QS_HEREDOC_RE = /^[^\n]*?<<(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*\n/;

/* A substitution whose text holds a here-document (git commit -m "$(cat <<'EOF' ... EOF)") has quotes the shell does not
   read as quotes. Returns { end, body } (the index of the closing parenthesis and the command line that opens the
   here-document), or null when it is not that shape. With an unquoted terminator word the here-document is itself
   filled in by the shell, so one that holds $( or a backtick is not read here. */
function qsHeredoc(text, at) {
  const m = QS_HEREDOC_RE.exec(text.slice(at, at + 4096));
  if (!m) return null;
  const tag = m[3];
  const first = at + m[0].length;
  const lines = text.slice(first).split('\n');
  let off = first;
  let found = -1;
  for (let k = 0; k < lines.length; k++) {
    const line = m[1] ? lines[k].replace(/^\t+/, '') : lines[k];
    if (line === tag) { found = k; break; }
    off += lines[k].length + 1;
  }
  if (found < 0) return null;
  const content = text.slice(first, off);
  if (!m[2] && (content.includes('$(') || content.includes('`'))) return null;
  const after = off + lines[found].length;
  const close = /^\s*\)/.exec(text.slice(after));
  if (!close) return null;
  return { end: after + close[0].length - 1, body: text.slice(at, first - 1) };
}

function quotedSubstBodies(text) {
  const bodies = [];
  const prior = [];
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") { if (ch === "'") quote = ''; continue; }
    if (ch === '\\') { i++; continue; }
    if (ch === '"') { quote = quote === '"' ? '' : '"'; continue; }
    if (ch === "'" && quote === '') { quote = "'"; continue; }
    // A `...` body is already read by analyze(); it is read again here only to carry the assignments that came before it.
    if (ch === '`' && prior.length) {
      const e = substSkipTick(text, i + 1);
      if (e < 0) continue;
      const tb = prior.join('; ') + '; ' + text.slice(i + 1, e).replace(/\\([`\\])/g, '$1');
      if (!qsTake(tb.length)) return { bodies, unread: true };
      bodies.push(tb);
      i = e;
      continue;
    }
    if (quote === '') {
      if (ch === ';' || ch === '\n' || ch === '&' || ch === '|') {
        const stmt = text.slice(start, i).trim();
        if (stmt && QS_PRIOR_RE.test(stmt) && !stmt.includes('$(') && !stmt.includes('`')) prior.push(stmt);
        start = i + 1;
      }
      continue;
    }
    if (ch !== '$' || text[i + 1] !== '(' || text[i + 2] === '(') continue;
    let end = substSkipParen(text, i + 2, 0);
    let body = end < 0 ? null : text.slice(i + 2, end);
    if (end < 0) {
      const h = qsHeredoc(text, i + 2);
      if (!h) return { bodies, unread: true };
      end = h.end;
      body = h.body;
    }
    const qb = prior.length ? prior.join('; ') + '; ' + body : body;
    if (!qsTake(qb.length)) return { bodies, unread: true };
    bodies.push(qb);
    i = end;
  }
  return { bodies, unread: quote !== '' && bodies.length > 0 };
}

/* The word that starts at i: { end, parts, subst } where parts are { lit } or { sub } (the text of a substitution) in order.
   When a substitution is not closed, its text runs to the end of the line and the word ends there. */
function substReadWord(s, i, nest) {
  const parts = [];
  let lit = '';
  let subst = false;
  const flush = () => { if (lit) { parts.push({ lit }); lit = ''; } };
  const addSub = (from, close, skip) => {
    flush();
    subst = true;
    parts.push({ sub: s.slice(from, close < 0 ? s.length : close) });
    return close < 0 ? s.length : close + skip;
  };
  while (i < s.length) {
    const c = s[i];
    if (SUBST_WORD_STOP.has(c)) break;
    if (c === '\\') { if (i + 1 < s.length) lit += s[i + 1]; i += 2; continue; }
    if (c === "'") { const j = s.indexOf("'", i + 1); lit += s.slice(i + 1, j < 0 ? s.length : j); i = j < 0 ? s.length : j + 1; continue; }
    if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\') { if (i + 1 < s.length) lit += s[i + 1]; i += 2; continue; }
        if (s[i] === '`') { i = addSub(i + 1, substSkipTick(s, i + 1), 1); continue; }
        if (s[i] === '$' && s[i + 1] === '(') { i = addSub(i + 2, substSkipParen(s, i + 2, nest + 1), 1); continue; }
        if (s[i] === '$' && s[i + 1] === '{') { i = addSub(i + 2, substSkipBrace(s, i + 2, nest + 1), 1); continue; }
        lit += s[i++];
      }
      i++;
      continue;
    }
    if (c === '`') { i = addSub(i + 1, substSkipTick(s, i + 1), 1); continue; }
    if (c === '$' && s[i + 1] === '(') { i = addSub(i + 2, substSkipParen(s, i + 2, nest + 1), 1); continue; }
    if (c === '$' && s[i + 1] === '{') { i = addSub(i + 2, substSkipBrace(s, i + 2, nest + 1), 1); continue; }
    lit += c;
    i++;
  }
  flush();
  return { end: Math.min(i, s.length), parts, subst };
}

const SUBST_DELIMS_RE = /[`$(){}'"\\;&|<>]/g;
/* The words of a substitution's text. Each blank-separated word is taken with its quotes, $, parentheses, braces and operators
   removed (/dev)/sda is /dev/sda) and again split at them. A ${name:-default} also gives its parts as words of their own. */
function substTokens(text) {
  const out = new Set();
  const add = (w) => {
    if (!w) return;
    out.add(w);
    if (/[:=?+%#,]/.test(w)) for (const piece of w.split(/[:=?+%#,]+/)) { const t = piece.replace(/^-+/, ''); if (t) out.add(t); }
  };
  for (const raw of text.split(/\s+/)) {
    add(raw.replace(SUBST_DELIMS_RE, ''));
    for (const w of raw.replace(SUBST_DELIMS_RE, ' ').split(/\s+/)) add(w);
  }
  return [...out];
}

/* Every path a target made of these parts can name: each word of a substitution on its own, and with the literal text before
   and after it (the other substitutions count as empty). Returns null when there are more than the cap. */
function substCandidates(parts) {
  const out = new Set();
  const lits = parts.map((p) => (p.lit === undefined ? '' : p.lit));
  out.add(lits.join(''));
  for (let k = 0; k < parts.length; k++) {
    if (parts[k].sub === undefined) continue;
    const pre = lits.slice(0, k).join('');
    const post = lits.slice(k + 1).join('');
    for (const t of substTokens(parts[k].sub)) {
      out.add(t);
      out.add(pre + t + post);
      if (out.size > SUBST_MAX_CANDIDATES) return null;
    }
  }
  return [...out];
}

/* 'block' when a redirect target made by a substitution can name a block device, 'overflow' when the text is nested or
   large beyond what is read, else ''. Substitutions are scanned for redirects of their own. */
function substRedirectHit(s, nest = 0) {
  if (nest > SUBST_MAX_NEST) return substTokens(s).some(isBlockDevice) ? 'block' : 'overflow';
  const inner = (text) => substRedirectHit(text, nest + 1);
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === "'") { const j = s.indexOf("'", i + 1); if (j < 0) break; i = j + 1; continue; }
    if ((c === '<' || c === '>') && s[i + 1] === '(') {
      // A process substitution runs its text as commands.
      const j = substSkipParen(s, i + 2, nest + 1);
      const h = inner(s.slice(i + 2, j < 0 ? s.length : j));
      if (h) return h;
      i = j < 0 ? s.length : j + 1;
      continue;
    }
    if (c === '"' || c === '`' || (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) {
      // A quoted string or a substitution outside a redirect target: the substitutions in it are scanned as commands.
      const w = substReadWord(s, i, nest);
      for (const p of w.parts) {
        if (p.sub !== undefined) { const h = inner(p.sub); if (h) return h; }
      }
      i = Math.max(w.end, i + 1);
      continue;
    }
    if (c === '>') {
      let j = i + 1;
      if (s[j] === '>' || s[j] === '|') j++;
      if (s[j] === '&') { j++; if (/[\d-]/.test(s[j] || '')) { i = j; continue; } }
      while (s[j] === ' ' || s[j] === '\t') j++;
      const w = substReadWord(s, j, nest);
      if (w.subst) {
        for (const p of w.parts) {
          if (p.sub !== undefined) { const h = inner(p.sub); if (h) return h; }
        }
        const cands = substCandidates(w.parts);
        if (cands === null) return 'overflow';
        if (cands.some(isBlockDevice)) return 'block';
        i = w.end;
        continue;
      }
      i = Math.max(j, i + 1);
      continue;
    }
    i++;
  }
  return '';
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

function checkSimple(words, depth, known) {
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
    const hit = analyze('env ' + text + ' ' + tail, depth + 1, known);
    if (hit) return hit;
  }
  if (!args.length) return null;
  const hit = checkHead(args, depth, known);
  if (hit || !un.unsure) return hit;
  // From the first wrapper on, so a word skipped as an option's value is read as a possible command as well.
  return checkLaterHeads(un.all, depth, known);
}

/* Whether the rules below read a command with this program name as its head. */
function headIsRead(name) {
  return RM_HEADS.has(name) || DISK_TOOLS.test(name) || SHELLS.has(name) || POWERSHELLS.has(name) || name === 'su' || name === 'eval' ||
    name === 'cmd' || name === 'find' || name === 'chmod' || name === 'chown' || name === 'chgrp' || name === 'dd' || Boolean(interpreterKind(name));
}

/* A wrapper chain that may not end on the program (an option zn does not know may have taken the next word as its value):
   each later word that names a program these rules read is checked as the head too, so the option cannot hide the command. */
function checkLaterHeads(args, depth, known) {
  let n = 0;
  for (let j = 1; j < args.length; j++) {
    if (!headIsRead(programName(args[j]))) continue;
    if (++n > LATER_HEADS_MAX) return OVERFLOW;
    const hit = checkHead(args.slice(j), depth, known);
    if (hit) return hit;
  }
  return null;
}

/* The rules for one simple command whose head is args[0]. */
function checkHead(args, depth, known) {
  const head = programName(args[0]);
  const rest = args.slice(1);

  // Shell code inside the command: sh -c "...", eval "...", pwsh -Command "...", cmd /c "...", su -c "..."
  let code = null;
  if (SHELLS.has(head) || head === 'su') {
    const k = rest.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
    if (k >= 0 && k + 1 < rest.length) code = rest[k + 1];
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
  if (code !== null && depth < MAX_DEPTH) {
    const hit = analyze(code, depth + 1, known);
    if (hit) return hit;
  }

  // Code an interpreter runs from its command line: python -c, node -e, perl -e, ruby -e.
  const kind = interpreterKind(head);
  if (kind && on('rm_root_home') && interpreterCode(kind, rest).some((c) => codeDeletesProtected(c))) return 'rm_root_home';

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
    // The program each -exec, -execdir, -ok or -okdir runs is a command of its own (find . -exec sh -c '...' \;): read it
    // like one, with the assignments in front of find. -execdir and -okdir run it in the folder of each file.
    let execs = 0;
    for (let j = 0; j < rest.length; j++) {
      const action = rest[j];
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(action)) continue;
      let e = j + 1;
      while (e < rest.length && rest[e] !== ';' && !(rest[e] === '+' && rest[e - 1] === '{}')) e++;
      const sub = rest.slice(j + 1, e);
      j = e;
      if (!sub.length || depth >= MAX_DEPTH) continue;
      if (++execs > LATER_HEADS_MAX) return OVERFLOW;
      const hit = checkSimple(sub, depth + 1, action.endsWith('dir') ? null : known);
      if (hit) return hit;
    }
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
    if ((rest.some((w) => w.startsWith('of=') && isBlockDevice(w.slice(3)))) && on('disk_overwrite')) return 'disk_overwrite';
  }
  if ((DISK_TOOLS.test(head) && rest.some((w) => isBlockDevice(w))) && on('disk_overwrite')) return 'disk_overwrite';
  return null;
}

function worldWritable(mode) {
  if (/^0?[0-7]{2}[2367]$/.test(mode) || /^[0-7]{4}$/.test(mode) && /[2367]$/.test(mode)) return true;
  const m = /^([ugoa]*)[+=][rwxXst]*w[rwxXst]*$/.exec(mode);
  return Boolean(m && (m[1] === '' || /[ao]/.test(m[1])));
}

function isRcPath(w) {
  const t = String(w).replace(/\\/g, '/').replace(/^~\//, '/').replace(/^\$\{?home\}?\//i, '/');
  return RC_UNIX_RE.test(t) || RC_PS_RE.test(String(w));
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

function isRcTarget(w) {
  const alts = braceAlts(w);
  return alts === null || alts.some(isRcPath);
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

// PowerShell options that take the next word as their value.
const PWSH_VALUE_FLAG_RE = /^-(?:executionpolicy|ep|windowstyle|w|inputformat|in|outputformat|o|of|workingdirectory|wd|configurationname|config|settingsfile|custompipename|version|v|psconsolefile)$/i;

/* A PowerShell that reads its program from stdin: no -Command, -File or -EncodedCommand with something else after it, no
   script operand; - (or -Command -, -File -) names stdin. */
function pwshReadsStdin(rest) {
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === '-') return true;
    if (!w.startsWith('-')) return false;
    const name = w.slice(1).split(/[:=]/)[0].toLowerCase();
    const inline = /[:=]/.test(w);
    if (name && ('command'.startsWith(name) || 'file'.startsWith(name) || /^e(?:c|n|nc|nco|ncod|ncode|ncoded|ncodedc\w*)?$/.test(name))) {
      return !inline && rest[i + 1] === '-' && !/^e/.test(name);
    }
    if (!inline && PWSH_VALUE_FLAG_RE.test(w)) i++;
  }
  return true;
}

/* The words of a pipeline segment from its program on. When the wrapper chain may not end on the program (unwrapDir's
   unsure) and its head is not a downloader, shell or interpreter, the first later word that is one starts it
   (curl URL | nice --adj 5 sh). A leading program that is not in the wrapper tables is read the same way as in
   checkSimpleWords (fakeroot curl URL | sh, eval curl URL | sh), unless it only prints or looks at its words. */
function pipeArgs(un) {
  const a = un.args;
  if (a.length < 2) return a;
  const lead = programName(a[0]);
  const unknownLead = !/[{}]/.test(a[0]) && (lead === 'eval' || (!headIsRead(lead) && !TEXT_HEADS.has(lead)));
  if (!un.unsure && !unknownLead) return a;
  const isProg = (w) => {
    const n = programName(w);
    return DOWNLOADERS.has(n) || SHELLS.has(n) || POWERSHELLS.has(n) || Boolean(interpreterKind(n)) || n === 'tee' || n === 'dd';
  };
  if (isProg(a[0])) return a;
  const j = a.findIndex((w, i) => i > 0 && isProg(w));
  return j > 0 ? a.slice(j) : a;
}

function checkPipeline(pipe, known = null) {
  const heads = pipe.map((s) => {
    const un = unwrapDir(stripRedirects(s.words));
    const a = pipeArgs(un);
    const alts = a.length ? braceAlts(a[0]) : [''];
    const names = (alts || [String(a[0])]).map(programName);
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
      if (!h.overflow && h.names.some((n) => POWERSHELLS.has(n))) {
        if (pwshReadsStdin(h.args.slice(1)) && on('pipe_to_shell')) return 'pipe_to_shell';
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
        if ((target !== null && isRcTarget(fromCwd(heads[j].dir, target))) && on('rc_download')) return 'rc_download';
      }
    }
  }
  // A redirect to a block device, with or without a download.
  for (const s of pipe) {
    for (const t of redirectTargets(s.words)) if ((isBlockDevice(t)) && on('disk_overwrite')) return 'disk_overwrite';
  }
  return null;
}

// The rules the current call looks for (null = all six). Set by checkCommand and denial; the check is synchronous.
let ENABLED = null;
function on(rule) { return ENABLED === null || ENABLED.has(rule); }

// Most backtick substitutions read from a changed folder in one command line; past it the line is refused.
const MAX_TICK_READS = 200;

// Most combinations of readings checked for one pipeline; past it the line is refused. As large as the readings one
// command over a loop list may have (shell-vars MAX_LOOP_READINGS), so such a command is not refused here instead.
const MAX_PIPE_READINGS = 256;

/* A pipeline whose commands each have several readings is checked once for every combination. */
function checkPipelineReadings(pipe, known) {
  let total = 1;
  for (const r of pipe) {
    total *= r.length;
    if (total > MAX_PIPE_READINGS) return OVERFLOW;
  }
  const idx = pipe.map(() => 0);
  for (let n = 0; n < total; n++) {
    const hit = checkPipeline(pipe.map((r, i) => r[idx[i]]), known);
    if (hit) return hit;
    for (let i = idx.length - 1; i >= 0; i--) { if (++idx[i] < pipe[i].length) break; idx[i] = 0; }
  }
  return null;
}

/* The variables a child shell string starts with while it is read (X=~ sh -c 'rm -rf $X'): set only around the
   checkSimple call of a command that has assignments in front of it, and copied by the checkSegments of that string. */
let ambientVars = null;
const PREFIX_WRAPPERS = new Set(['env', 'sudo', 'doas', 'time', 'nohup', 'command', 'exec', 'builtin', 'nice', 'ionice', 'stdbuf']);
const PREFIX_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/* The names a double-quoted part of the command text refers to: the shell fills those in before the command starts, so an
   assignment placed in front of the command is not what they read. */
function doubleQuotedNames(raw) {
  const names = new Set();
  let q = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && q !== "'") { i++; continue; }
    if (q === "'") { if (ch === "'") q = ''; continue; }
    if (ch === '"') { q = q === '"' ? '' : '"'; continue; }
    if (ch === "'" && q === '') { q = "'"; continue; }
    if (ch === '$' && q === '"') {
      const m = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(raw.slice(i, i + 80));
      if (m) names.add(m[1] || m[2]);
    }
  }
  return names;
}

/* The scope a child shell starts with when the command has assignments in front of it (X=~ sh -c '...', also through env,
   sudo, time, nohup): the line's variables plus those. Null when there are none to add; OVERFLOW when they pass the
   assignment limits (the line is refused). */
function prefixScope(vars, words, raw) {
  const pairs = [];
  for (const w of words) {
    if (PREFIX_ASSIGN_RE.test(w)) pairs.push(w);
    else if (w.startsWith('-') || PREFIX_WRAPPERS.has(programName(w))) continue;
    else break;
  }
  if (!pairs.length) return null;
  const skip = raw ? doubleQuotedNames(raw) : new Set();
  const use = pairs.filter((w) => !skip.has(w.slice(0, w.indexOf('='))));
  if (!use.length) return null;
  const scope = shellVars.cloneScope(vars);
  shellVars.applyVariants(scope, use, ';');
  return scope.overflow ? OVERFLOW : scope;
}

/* `cwd0` is the folder a cd or pushd earlier in the same command line moved to (null = unknown). A cd inside a pipeline or a background command runs in a subshell and does not count. */
function checkSegments(segs, depth, cwd0 = null) {
  let pipe = []; // the commands of the current pipeline: for each, its readings (one per value its variables may hold)
  let known = cwd0; // the folder reached so far: a chain, CWD_LOST, or null when unknown
  // A ( group runs in a subshell: a cd inside it does not move the folder of what follows the ). Each "(" saves the folder.
  const groups = [];
  let ticks = 0;
  const vars = ambientVars ? shellVars.cloneScope(ambientVars) : shellVars.newScope();
  for (let seg of segs) {
    // Literal variables assigned earlier on the line are filled in (X=curl; $X url | sh). A variable an assignment may not
    // have changed (after &&, in an if, ...) holds each of its values, and every reading is checked.
    const readings = shellVars.applyVariants(vars, seg.words, seg.sep, seg.opens || 0);
    if (vars.overflow) return OVERFLOW;
    if (seg.sep === '(' && groups.length < MAX_SEGMENTS) groups.push(known);
    const segs1 = readings.map((words) => (words === seg.words ? seg : { ...seg, words }));
    for (const s1 of segs1) {
      // An assignment in front of the command is part of what a child shell it starts reads.
      const pre = prefixScope(vars, s1.words, seg.dq);
      if (pre === OVERFLOW) return OVERFLOW;
      const outer = ambientVars;
      if (pre) ambientVars = pre;
      let hit;
      try { hit = checkSimple(s1.words, depth, known); } finally { ambientVars = outer; }
      if (hit) return hit;
    }
    seg = segs1[0];
    // A command substitution in backticks starts in the folder the line has reached, like $( ) and sh -c. While the folder is
    // still the one the line started in, the whole-line reading in analyze() has already covered it.
    if (seg.raw && known !== cwd0 && depth < MAX_DEPTH) {
      if (++ticks > MAX_TICK_READS) return OVERFLOW;
      const inner = backtickCode(seg.raw);
      const innerHit = inner ? analyze(inner, depth + 1, known) : null;
      if (innerHit) return innerHit;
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
      const hit2 = checkPipelineReadings(pipe, known);
      if (hit2) return hit2;
      pipe = [];
    }
    // A ( dropped after a pipe (curl URL | (sh)) opens a group of its own: save the folder so its ) pops that entry, not the enclosing one.
    for (let i = 0; i < (seg.opens || 0) && groups.length < MAX_SEGMENTS; i++) groups.push(known);
    if (seg.sep === ')' && groups.length) known = groups.pop();
  }
  return pipe.length ? checkPipelineReadings(pipe, known) : null;
}

// The most process substitutions with a brace list that one line may hold; past it the line is refused, not read.
const MAX_PROC_SUBST_READS = 16;
const MAX_PROC_SUBST_WORDS = 256;
/* The words the shell makes of the words of a command: every brace list put in place as separate words (empty ones dropped).
   null when no word holds a brace list; 'over' when a list has too many alternatives or the result has too many words. */
function flatBraceWords(words) {
  if (!words.some((w) => w.includes('{'))) return null;
  const flat = [];
  let listed = false;
  for (const w of words) {
    const alts = braceAlts(w);
    if (alts === null) return 'over';
    if (alts.length !== 1 || alts[0] !== w) listed = true;
    for (const x of alts) if (x !== '') flat.push(x);
    if (flat.length > MAX_PROC_SUBST_WORDS) return 'over';
  }
  return listed ? flat : null;
}
/* A script read from a process substitution is read after the shell expands its brace lists: sh <(c{u,}rl URL) and
   sh <({curl,-s,URL}) are sh <(curl crl URL) and sh <(curl -s URL). Each substitution body is put back as the words
   the shell makes of it and the line is read again by the two patterns that take a script from a substitution. */
function procSubstBraceHit(text) {
  if (!text.includes('<(') || !text.includes('{')) return null;
  let from = 0;
  let reads = 0;
  for (;;) {
    const at = text.indexOf('<(', from);
    if (at < 0) return null;
    from = at + 2;
    let depth = 1;
    let end = from;
    for (; end < text.length && depth > 0; end++) {
      if (text[end] === '(') depth++;
      else if (text[end] === ')') depth--;
    }
    const body = depth === 0 ? text.slice(from, end - 1) : text.slice(from);
    if (!body.includes('{')) continue;
    if (++reads > MAX_PROC_SUBST_READS) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    const flat = flatBraceWords(body.split(/\s+/).filter(Boolean));
    if (flat === null) continue;
    if (flat === 'over') return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    const read = text.slice(0, at) + '<(' + flat.join(' ') + (depth === 0 ? ')' : '') + text.slice(end);
    if ((SOURCE_DOWNLOAD_RE.test(read) || SHELL_STDIN_DOWNLOAD_RE.test(read)) && on('pipe_to_shell')) return 'pipe_to_shell';
  }
}

function analyze(cmd, depth = 0, known = null) {
  const text = String(cmd);
  if (text.length > MAX_CHARS) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
  // Text inside quotes is data (echo "a fork bomb is :(){ :|:& };:"); the code a shell runs from a string is checked
  // again on its own below, so the patterns that do not need the quotes read the text without them.
  // (Past QUOTE_SCAN_MAX the quotes are left in: finding every pair is the one step that is not linear.)
  const bare = text.length > QUOTE_SCAN_MAX ? text : text.replace(QUOTED_RE, "''");
  if ((FORK_BOMB_RE.test(bare)) && on('fork_bomb')) return 'fork_bomb';
  // PowerShell reading: a backtick and a line break continue the line, and so does a next line that starts with a pipe
  // (PowerShell 7), so `iwr URL` + newline + `| iex` is `iwr URL | iex`.
  const psBare = bare.includes('`') || bare.includes('\n')
    ? bare.replace(/`\r?\n/g, ' ').replace(PS_TICK_RE, '').replace(PS_NEXT_PIPE_RE, ' |')
    : bare;
  if ((SHELL_RUNS_DOWNLOAD_RE.test(text) || SOURCE_DOWNLOAD_RE.test(bare) || SHELL_STDIN_DOWNLOAD_RE.test(text) || PS_PIPE_RE.test(psBare) || PS_CALL_RE.test(psBare)) && on('pipe_to_shell')) return 'pipe_to_shell';
  const braceSubstHit = procSubstBraceHit(text);
  if (braceSubstHit) return braceSubstHit;
  if ((PS_DISK_RE.test(bare)) && on('disk_overwrite')) return 'disk_overwrite';
  // A redirect whose target is a command substitution is read whole (the word scanner ends a word at its first parenthesis).
  if (text.includes('>') && (text.includes('$(') || text.includes('`') || text.includes('${')) && on('disk_overwrite')) {
    const substHit = substRedirectHit(text);
    if (substHit === 'block') return 'disk_overwrite';
    if (substHit === 'overflow') return OVERFLOW;
  }
  const segs = segmentsOf(text);
  const hit = checkSegments(segs, depth, known);
  if (hit) return hit;
  // A command substitution in backticks runs its text as commands (echo `rm -rf ~`); read them like a sh -c string.
  if (depth < MAX_DEPTH && text.includes('`')) {
    const inner = backtickCode(text);
    const innerHit = inner ? analyze(inner, depth + 1, known) : null;
    if (innerHit) return innerHit;
  }
  // A command substitution inside double quotes runs its text as commands ("$(rm ...)"): each one is read like a command of its
  // own, and the same decision applies to the whole line. One that cannot be read (not closed, nested too deep, too many) is refused.
  if (text.includes('$(') || text.includes('`')) {
    const q = quotedSubstBodies(text);
    if ((q.unread || (q.bodies.length && depth >= MAX_DEPTH)) && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
    for (const body of q.bodies) {
      const qHit = analyze(body, depth + 1, known);
      if (qHit) return qHit;
    }
  }
  // POSIX reading: an unquoted backslash escapes the next character and is removed (r\m, cu\rl, .bash\rc). The Windows
  // reading above keeps it as a path separator and runs first, so this one only adds blocks: any rule it hits counts.
  if (text.includes('\\')) {
    const posixHit = checkSegments(segmentsOf(text, true), depth, known);
    if (posixHit) return posixHit;
  }
  // ANSI-C quoting: bash reads $'\x63url' as curl, and the locale form $"..." as "...". The words are decoded
  // the way bash does, then read again with every rule; as above, this reading only adds a block. A limit hit while
  // reading the decoded text (a long variable expansion before it, too many commands) is a refusal too: it is never
  // dropped, or the text inside the quotes would go unread.
  if (text.includes("$'") || text.includes('$"')) {
    const ansiSegs = segmentsOf(policyModule()._decodeAnsiC(text), true);
    const ansiHit = checkSegments(ansiSegs, depth, known);
    if (ansiHit) return ansiHit;
    if (ansiSegs.truncated && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
  }
  // Fail closed: never allow a line whose tail was not read.
  return segs.truncated && (ENABLED === null || ENABLED.size > 0) ? OVERFLOW : null;
}

/* Node and Python must read the same white space. JS \s and Python str.isspace differ beyond ASCII, so both fold this
 * one set to a plain space before reading a line (the reading that blocks wins): the no-break, en, em, thin, ideographic
 * and other Unicode spaces, the line and paragraph separators and NEL, the byte order mark, the Mongolian vowel
 * separator, the information separators U+001C to U+001F and the carriage return. */
const UNICODE_SPACE_RE = /[\u000d\u001c-\u001f\u0085\u00a0\u1680\u180e\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g;

/**
 * Check one shell command (Bash, sh, zsh or PowerShell text).
 * Returns the same shape as evaluate(): { verdict: 'allow' | 'block', confidence, rule, reason, engine, rules_version }.
 */
function checkCommand(command) {
  if (typeof command === 'string') command = command.replace(UNICODE_SPACE_RE, ' ');
  let hit = null;
  if (typeof command === 'string') {
    qsBudget = { bodies: 0, chars: 0 };
    try { hit = analyze(command, 0); } finally { qsBudget = null; ambientVars = null; }
  }
  if (!hit) return { verdict: 'allow', confidence: 1.0, rule: 'none', reason: null, engine: 'oss-local', rules_version: COMMAND_RULES_VERSION };
  return {
    verdict: 'block',
    confidence: 0.95,
    rule: 'destructive:' + hit,
    reason: 'Destructive command: ' + (REASONS[hit] || OVERFLOW_REASON),
    engine: 'oss-local',
    rules_version: COMMAND_RULES_VERSION,
  };
}

/** The deny message for the agent hooks, or null. */
function denial(command, rules) {
  if (typeof command !== 'string') return null;
  // The agent hooks read the same white space as checkCommand: the same set is folded to a plain space first.
  command = command.replace(UNICODE_SPACE_RE, ' ');
  const saved = ENABLED;
  ENABLED = rules ? new Set(rules) : null;
  let hit;
  qsBudget = { bodies: 0, chars: 0 };
  try { hit = analyze(command, 0); } finally { ENABLED = saved; qsBudget = null; ambientVars = null; }
  if (!hit) return null;
  return 'zn blocked this: ' + (REASONS[hit] || OVERFLOW_REASON) + ' (rule: destructive:' + hit + '). ' +
    'Ask the user to confirm before running this command. If they want it, they can run it in their own terminal; do not run it yourself.';
}

/** The rules the agent hooks apply when the user has not changed anything. The other four are opt-in. */
const DEFAULT_RULES = ['rm_root_home', 'disk_overwrite'];

module.exports = { checkCommand, denial, DEFAULT_RULES, COMMAND_RULES_VERSION, UNICODE_SPACE_RE, RULES: Object.keys(REASONS).map((k) => 'destructive:' + k) };
