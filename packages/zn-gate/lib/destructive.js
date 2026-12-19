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

const COMMAND_RULES_VERSION = '2026-12-19.1';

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
const { normalizeWin32Spelling, dropStreamsAndDots } = require('./win-path');
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'rbash', 'fish', 'csh', 'tcsh', 'nu']);
const POWERSHELLS = new Set(['pwsh', 'powershell']);
const DOWNLOADERS = new Set(['curl', 'wget', 'wget2', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'aria2c', 'fetch', 'http', 'https', 'xh', 'xhs',
  'lynx', 'w3m', 'links', 'elinks', 'axel', 'lwp-request']);
const RM_HEADS = new Set(['rm', 'remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const CMD_HEADS = new Set(['rd', 'rmdir', 'del', 'erase']);
const DISK_TOOLS = /^(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|mkswap|wipefs|shred|blkdiscard)$/;
// Commands that change a disk only in some forms: read below by their options and sub-commands, not by the name alone.
const DISK_HEADS = new Set(['tee', 'cp', 'ddrescue', 'dcfldd', 'dc3dd', 'sgdisk', 'fdisk', 'cfdisk', 'gdisk', 'cgdisk', 'sfdisk', 'parted', 'cryptsetup', 'nvme', 'diskutil']);
const PERM_HEADS = new Set(['chmod', 'chown', 'chgrp', 'setfacl', 'chattr']);
// Options that only read or list (fdisk -l, sfdisk -d, gdisk -l, sgdisk -p): a command with one of them changes nothing.
const PART_READ_RE = {
  gdisk: /^(?:-l|-V|-h|-\?|--version|--help)$/,
  cgdisk: /^(?:-V|-h|--version|--help)$/,
  cfdisk: /^(?:-V|-h|--version|--help)$/,
};
// fdisk and sfdisk are read-only only when every option is one of these exact listing options (no cluster, no attached value:
// fdisk -walways or -Lalways write): any other option, or none at all, can change the disk.
const PART_LIST_OPTS = {
  fdisk: new Set(['-l', '--list', '-s', '--getsize', '-V', '--version', '-h', '--help', '-x', '--list-details']),
  sfdisk: new Set(['-l', '--list', '-s', '--show-size', '-d', '--dump', '-J', '--json', '-V', '--version', '-F', '--list-free', '-h', '--help', '--verify', '--list-types', '--show-geometry']),
};
function partListOnly(head, rest) {
  const opts = rest.filter((w) => w.startsWith('-') && w !== '-');
  return opts.length > 0 && opts.every((w) => PART_LIST_OPTS[head].has(w));
}
// sgdisk changes the disk with any option that is not one of these (print, info, verify, backup to a file, list types ...).
const SGDISK_READ_RE = /^(?:-(?:[bOpvEFfLVh]|i\d*)|--(?:print|print-mbr|info|verify|backup|end-of-largest|first-in-largest|first-aligned-in-largest|list-types|version|help)(?:=.*)?)$/;
const PARTED_WRITE = new Set(['mklabel', 'mktable', 'mkpart', 'mkpartfs', 'rm', 'resizepart', 'resize', 'mkfs', 'set', 'name', 'toggle', 'move', 'rescue', 'disk_set', 'disk_toggle', 'cp']);
const CRYPT_WRITE = new Set(['luksformat', 'erase', 'lukserase', 'lukskillslot', 'luksremovekey', 'luksheaderrestore', 'reencrypt', 'format']);
const NVME_WRITE = new Set(['format', 'sanitize', 'delete-ns', 'write-zeroes', 'write-uncor', 'dsm']);
const DISKUTIL_WRITE = new Set(['erasedisk', 'erasevolume', 'zerodisk', 'randomdisk', 'secureerase', 'partitiondisk', 'repartitiondisk', 'reformat', 'mergepartitions', 'splitpartition', 'resizevolume', 'deletecontainer', 'deletevolume']);
const ICACLS_MUTATE_RE = /^\/(?:grant(?::r)?|deny|setowner|reset|remove(?::[gd])?|inheritance:[a-z]|restore)$/i;
const ICACLS_BROAD_RE = /^(?:everyone|users|authenticated users|\*s-1-1-0|\*s-1-5-32-545|builtin\\users):/i;
const FIND_TESTS = /^-(?:i?name|i?path|i?wholename|i?regex|type|[acm]time|[acm]min|newer\w*|size|user|group|perm|empty|links|inum|samefile|executable|readable|writable|uid|gid)$/;
// Words that start a command without being one: a group, the branches of if / while / until / for, and negation.
const SHELL_KEYWORDS = new Set(['{', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!']);
const SUDO_ARG_FLAGS = new Set(['-u', '-g', '-h', '-p', '-C', '-T', '-r', '-t', '-U', '-D', '-R', '--user', '--group', '--host', '--prompt',
  '--close-from', '--other-user', '--role', '--type', '--command-timeout', '--chroot']);
// More words than this that could each be the command behind an unsure wrapper chain: the line is refused, not guessed at.
const LATER_HEADS_MAX = 64;

const SYSTEM_DIRS = new Set(['/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib32', '/lib64', '/opt', '/proc', '/root',
  '/sbin', '/srv', '/sys', '/usr', '/var', '/Users', '/System', '/Library', '/Applications', '/private', '/Volumes']);
const SYSTEM_SAMPLES = [...SYSTEM_DIRS];
const HOME_WORDS = new Set(['~', '$home', '${home}', '$userprofile', '${userprofile}', '%userprofile%', '$env:userprofile', '$env:home', '$env:homepath']);
const BLOCK_DEVICE_RE = /^\/dev\/(?:sd[a-z]+\d*|hd[a-z]+\d*|vd[a-z]+\d*|xvd[a-z]+\d*|nvme\d+(?:n\d+(?:p\d+)?)?|mmcblk\d+(?:p\d+)?|disk\d+(?:s\d+)?|rdisk\d+(?:s\d+)?|md\d+|dm-\d+|mapper\/[A-Za-z0-9._-]+|disk\/by-(?:id|uuid|label|path|partuuid|partlabel|diskseq)\/(?!\.+$)[A-Za-z0-9._:+@=-]+)$/;
const RC_UNIX_RE = /\/\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|zlogout|kshrc|mkshrc|cshrc|tcshrc|login|logout|xprofile|xinitrc|xsession|xsessionrc|inputrc)$|\/\.ssh\/authorized_keys2?$|\/fish\/config\.fish$|\/fish\/conf\.d\/[^/]+\.fish$|\/autostart\/[^/]+\.desktop$|\/environment\.d\/[^/]+\.conf$|^\/etc\/(?:zshenv|zprofile|csh\.cshrc|csh\.login|bash\.bash_logout|zsh\/zshenv|zsh\/zprofile|zsh\/zlogin)$|^\/etc\/(?:profile|bash\.bashrc|zshrc|zsh\/zshrc|environment)$|^\/etc\/profile\.d\//;
const RC_PS_RE = /^\$profile(?:\.\w+)?$|(?:^|[\\/])(?:microsoft\.[a-z0-9.]+_)?profile\.ps1$/i;

const QUOTED_RE = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const FORK_BOMB_RE = /(?<![\w:])([A-Za-z_:][\w:]*)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1(?!\w)/;
// Unquoted command substitutions and process substitutions are not split into words by the tokenizer.
// The downloader inside the substitution may be written \curl, env curl, command -p curl or /usr/bin/curl, and the shell
// /bin/sh or env sh. Every quantifier below is over a class that cannot also match the separator after it, so the scan is linear.
const SUBST_DL_SRC = String.raw`(?:(?:env|command|exec|nohup)\s+(?:(?:-\S*|\w+=\S*)\s+)*)?\\?(?:[\w.~-]*\/)*(?:(?:c\\?u\\?r\\?l|w\\?g\\?e\\?t)\b|(?:xhs?|https?)(?=\s))`;
const SUBST_SHELL_SRC = String.raw`(?:[\w.~-]*\/)*(?:(?:ba|z|da|k)?sh|fish|t?csh)`;
const SHELL_RUNS_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])(?:eval|` + SUBST_SHELL_SRC + String.raw`\s+(?:-\w+\s+)*-\w*c)\s+["']?(?:\$\(|` + '`' + String.raw`)\s*` + SUBST_DL_SRC);
const SOURCE_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])(?:source|\.|` + SUBST_SHELL_SRC + String.raw`)\s+(?:-\w+\s+)*<\(\s*` + SUBST_DL_SRC);
// A shell that reads its program from a substitution on stdin: bash < <(curl URL), sh <<< "$(curl URL)".
const SHELL_STDIN_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])` + SUBST_SHELL_SRC + String.raw`\s+(?:-\S*\s+)*(?:<\s*<\(|<<<\s*["']?(?:\$\(|` + '`' + String.raw`))\s*` + SUBST_DL_SRC);
// A PowerShell download piped to iex: iwr URL | iex, (New-Object Net.WebClient).DownloadString(URL) | iex. See psDownloadToIex.
const PS_DL_START_RE = /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b|\bdownloadstring\(/i;
const PS_CALL_RE = /(?:^|[\s;&|(])(?:iex|invoke-expression)\b[\s($]*(?:\(\s*)*(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|new-object\s+(?:system\.)?net\.webclient)\b/i;
// PowerShell escapes a character with a backtick (i`wr, Invoke-`Expression). Only a backtick inside a word counts: in
// POSIX shells a backtick starts a command substitution, so the text is never stripped for the other patterns.
const PS_NEXT_PIPE_RE = /\r?\n[ \t]*\|/g;
const PS_TICK_RE = /(?:(?<=[\s|;&(A-Za-z0-9_.-])|^)`(?=[A-Za-z-])/g;
const PS_WRITERS = new Set(['add-content', 'set-content', 'out-file', 'ac', 'sc']);
const PS_DISK_RE = /(?:^|[\s;&|(])(?:format-volume|clear-disk)\b/i;
// The stage that runs the download: iex right after the pipe (| iex) or in a later stage (| % { iex $_ }, | Out-String | iex).
// The iex must start a command (after a pipe, brace, parenthesis or &), so a word such as `grep iex` does not count.
const PS_IEX_STAGE_RE = /[|{(&]\s*(?:&\s*)?(?:iex|invoke-expression)\b/i;
/* A PowerShell download whose output a later stage of the same pipeline runs with iex (iwr URL | iex, irm URL | Out-String
   | iex, iwr URL | % { iex $_ }). Read one statement at a time (the text is cut at ; and line breaks outside quotes and parentheses): the first download of
   the statement, then its first pipe, then an iex that starts a command after it. There is no limit on how far apart they
   are, and every step is one linear scan. */
function psStatements(text) {
  // Cut at ; and line breaks, but not inside quotes or parentheses (a URL such as ?x=1;y=2 in DownloadString('...')).
  // An unbalanced quote or parenthesis only merges statements, which can block more, never less.
  const out = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') { if (depth > 0) depth--; }
    else if ((c === ';' || c === '\n') && depth === 0) {
      // A line break right after a pipe (spaces, tabs or \r in between) continues the pipeline: PowerShell reads the next line as its next stage.
      if (c === '\n') {
        let j = i - 1;
        while (j >= start && (text[j] === ' ' || text[j] === '\t' || text[j] === '\r')) j--;
        if (j >= start && text[j] === '|') continue;
      }
      out.push(text.slice(start, i)); start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}
function psDownloadToIex(text) {
  for (const stmt of psStatements(text)) {
    const m = PS_DL_START_RE.exec(stmt);
    if (!m) continue;
    const p = stmt.indexOf('|', m.index + m[0].length);
    if (p >= 0 && PS_IEX_STAGE_RE.test(stmt.slice(p))) return true;
  }
  return false;
}
// A PowerShell download in the same command as the Add-Content / Set-Content / Out-File that writes it.
const PS_DL_WORD_RE = /(?:^|[\s(|;{])(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b|\bdownloadstring\s*\(|\bnew-object\s+(?:system\.)?net\.webclient\b/i;
const PS_WRITER_RE = /(?:^|[\s|;(&{])(?:add-content|set-content|out-file|ac|sc|tee-object)\b/i;
const PS_PROFILE_RE = /\$profile(?:\.\w+)?(?![\w.])|(?:^|[\s\\/"'])(?:microsoft\.[a-z0-9.]+_)?profile\.ps1\b/i;
// A download in a command substitution or process substitution: echo "$(curl URL)", echo `wget -qO- URL`, cat <(curl URL).
const DOWNLOAD_SUBST_RE = new RegExp(String.raw`(?:\$\(|` + '`' + String.raw`|<\()\s*` + SUBST_DL_SRC);
// A shell that reads its program from stdin and nothing else: | sh, | sudo bash -s, | env zsh.
const PIPE_TO_STDIN_SHELL_RE = /\|&?\s*(?:(?:sudo|doas|env|nohup|exec|command)\s+(?:-\S+\s+)*)*(?:[\w.~-]*\/)*(?:(?:ba|z|da|k|a|mk|rb)?sh|fish|t?csh|nu)(?:\s+-s)?\s*(?:$|[;&|)])/;
// A here-document with an unquoted delimiter whose first line is a download substitution: sh <<EOF, then $(curl URL).
const SHELL_HEREDOC_DOWNLOAD_RE = new RegExp(String.raw`(?:^|[\s;&|(])` + SUBST_SHELL_SRC + String.raw`\s+(?:-\S*\s+)*<<-?\s*[A-Za-z_]\w*[ \t]*\r?\n\s*(?:\$\(|` + '`' + String.raw`)\s*` + SUBST_DL_SRC);
const RC_REDIRECT_RE = />>?\|?\s*["']?([^\s"';&|()<>]+)/g;
const RC_TEE_RE = /\btee\s+(?:-\S+\s+)*["']?([^\s"';&|()<>]+)/g;
// ${IFS}, $IFS, ${IFS:0:1}, ${IFS%?}: the shell's own word separator, written as a variable.
const IFS_REF_RE = /\$\{IFS(?:[:%#/^,][^}\n]{0,32})?\}|\$IFS(?![A-Za-z0-9_])/g;

// Code an interpreter runs from its command line (python -c, node -e, perl -e, ruby -e) and a download piped into one.
// The option patterns are linear: an option word that may say "no program from stdin" has at most 32 letters on
// each side of its key letter. A longer word is not taken as such an option, so a pipe into it stays blocked.
// A name may carry any version suffix (python4, pypy2, python3.11.2, node22.1.0, nodejs18, perl5.36.0, ruby3.2.2).
const INTERPRETER_RE = /^(?:py|python|pypy|node|nodejs|perl|ruby)(?:\d+(?:\.\d+){0,5})?$/;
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
const OI_LITERAL_RE = /^[rRbBuUfF]{0,2}(['"`])((?:[^'"`\\\r\n]|\\.)*)\1/;
// A literal that is still open where the text read ends (no closing quote, quote or line break before it).
const OI_OPEN_LITERAL_RE = /^[rRbBuUfF]{0,2}['"`](?:[^'"`\\\r\n]|\\.)*\\?$/;
// How much code after a delete call is read; a path literal still open past it is refused.
const OI_WINDOW = 8192;
// A later keyword argument that names the path: rmtree(ignore_errors=True, path='/etc'). Looked for up to the first ), ; or
// line break and within this many characters.
const OI_KWARG_RE = /,\s?(?:path|dirname|dir)\s?=(?!=)/g;
const OI_KWARG_END_RE = /[);\n]/;
const OI_KWARG_SPAN = 512;
const OI_ENV_HOME_RE = /\$ENV\{['"]?HOME['"]?\}|\$\{?HOME\}?|%USERPROFILE%/gi;

// policy.js requires this file back, so it is loaded on first use. The result is kept: calling require() for every word
// repeats the module lookup (file-system checks), which is slow on Windows and was most of the time of a long line there.
let policyCached = null;
function policyModule() {
  if (policyCached === null) policyCached = require('./hooks/policy');
  return policyCached;
}

/* A shell glob as a regular expression (* and ? stay inside one path segment, [..] is a class), or null when it is too long
   or cannot be turned into one. Callers do not read null as "no match": they use globTester, which falls back to a looser test. */
const GLOB_CHARS_RE = /[*?[]/;
const GLOBSTAR_SRC = '(?:[^/]*\\/)*';
function globRegex(pattern) {
  if (pattern.length > 200) return null;
  let src = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      // A bare ** component is a globstar: it stands for zero or more folders, so /**/etc can be /etc and /usr/** can be /usr.
      let k = i;
      while (pattern[k] === '*') k++;
      if (k - i >= 2 && (i === 0 || pattern[i - 1] === '/') && pattern[k] === '/') {
        if (!src.endsWith(GLOBSTAR_SRC)) src += GLOBSTAR_SRC;
        i = k;
        continue;
      }
      if (k - i >= 2 && i > 0 && pattern[i - 1] === '/' && k === pattern.length) {
        if (src.endsWith('\\/')) src = src.slice(0, -2) + '(?:\\/.*)?';
        else if (src.endsWith('/')) src = src.slice(0, -1) + '(?:/.*)?';
        else src += '.*';
        break;
      }
    }
    if (c === '*') { if (!src.endsWith('[^/]*')) src += '[^/]*'; }
    else if (c === '?') src += '[^/]';
    else if (c === '[') {
      let j = i + 1;
      if (pattern[j] === '!' || pattern[j] === '^') j++;
      if (pattern[j] === ']') j++;
      while (j < pattern.length && pattern[j] !== ']') j++;
      if (j >= pattern.length) { src += '\\['; continue; }
      let body = pattern.slice(i + 1, j).replace(/\\/g, '\\\\').replace(/\[/g, '\\[');
      if (body[0] === '!') body = '^' + body.slice(1);
      src += '[' + body + ']';
      i = j;
    } else src += c.replace(/[.+^${}()|\\\]/]/g, '\\$&');
  }
  try { return new RegExp('^' + src + '$'); } catch (_) { return null; }
}

/* The slashes a glob can name, and how many of its path components are a bare ** (with globstar such a component stands for
   zero or more folders, so it can also take away slashes). A bracket class never matches a slash (nor does * or ?), so only
   the slashes outside classes count. An unclosed [ is a literal, as in globRegex. */
function globShape(pattern) {
  // Linear: a class that closes is jumped over, and once no ] is left after a [ no later [ can close either, so the
  // position of the last ] decides that without scanning (a word of many unclosed [ costs time in proportion to its length).
  const lastClose = pattern.lastIndexOf(']');
  let slashes = 0;
  let globstars = 0;
  let stars = 0; // length of the run of * that fills the component so far; -1 once anything else is in it
  const endComponent = () => { if (stars >= 2) globstars++; };
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '[') {
      let j = i + 1;
      if (pattern[j] === '!' || pattern[j] === '^') j++;
      if (pattern[j] === ']') j++;
      if (j <= lastClose) { i = pattern.indexOf(']', j); stars = -1; continue; }
      stars = -1;
    } else if (c === '/') { slashes++; endComponent(); stars = 0; }
    else if (c === '*') { if (stars >= 0) stars++; }
    else stars = -1;
  }
  endComponent();
  return { slashes, globstars };
}

/* A test for "the glob could name this text". When the glob has no regular expression (too long, or odd), it fails closed:
   the text only has to start with the literal part before the first glob character and end with the literal part after
   the last one, and have as many slashes (a glob character never stands for a slash). A bare ** component may stand for
   zero or more folders (globstar), so when the glob has some the text only needs at least the slashes of the glob without
   them: with k of them a glob of k ** components and etc can name /etc. A removed component can also make the literal
   start and end overlap (the slash before etc is both), so the length check only applies without them.
   That answers yes wherever the shell could expand the glob to the
   text, and sometimes where it could not, never the other way. */
function globTester(pattern) {
  const re = globRegex(pattern);
  if (re !== null) return (s) => re.test(s);
  const k = pattern.search(GLOB_CHARS_RE);
  if (k < 0) return (s) => s === pattern;
  let e = pattern.length;
  while (e > k + 1 && !'*?[]'.includes(pattern[e - 1])) e--;
  const head = pattern.slice(0, k);
  const tail = pattern.slice(e);
  const shape = globShape(pattern);
  const parts = shape.slashes + 1;
  const least = parts - shape.globstars;
  const count = shape.globstars > 0 ? (n) => n >= least : (n) => n === parts;
  const room = shape.globstars > 0 ? 0 : head.length + tail.length;
  return (s) => s.length >= room && s.startsWith(head) && s.endsWith(tail) && count(s.split('/').length);
}

/* True when the glob `pattern` could name one of `samples` (the shell expands it to every match, so any of them may be hit). */
function globCouldMatch(pattern, samples) {
  if (!GLOB_CHARS_RE.test(pattern)) return false;
  const test = globTester(pattern);
  return samples.some((s) => test(s));
}

const BLOCK_SAMPLES = ['sda', 'sdb', 'sdz', 'sda1', 'hda', 'hda1', 'vda', 'vda1', 'xvda', 'xvda1', 'nvme0n1', 'nvme0n1p1', 'mmcblk0',
  'mmcblk0p1', 'disk0', 'disk0s1', 'rdisk0', 'md0', 'dm-0', 'mapper/root', 'nvme0', 'disk/by-id/ata-X', 'disk/by-uuid/0000-0000', 'disk/by-label/X',
  'disk/by-path/pci-0000:00:1f.2-ata-1', 'disk/by-partuuid/0000', 'disk/by-partlabel/X', 'disk/by-diskseq/1'].map((n) => '/dev/' + n);
/* A block device, or a glob that can match one (/dev/sd?, /dev/sd[ab], /dev/nvme*). */
function isBlockDevice(w) {
  return BLOCK_DEVICE_RE.test(w) || (w.startsWith('/dev/') && globCouldMatch(w, BLOCK_SAMPLES));
}

/* The text with ${IFS}, $IFS and ${IFS:0:1} read as the space they stand for (a command whose words are joined by ${IFS}). */
function foldIfs(text) { return String(text).replace(IFS_REF_RE, ' '); }

/* cmd.exe is in play: the platform is Windows, or the line itself runs cmd or a batch file. A caret is an escape only there;
   in a POSIX shell r^d is a different program, so it is not read as rd. The platform can be set for a check (tests). */
let PLATFORM = null;
/* Whether a word of the line is cmd, cmd.exe or a .bat/.cmd file (any folder before it). Checked word by word with string
   operations, so a very long path-like word costs time in proportion to its length. */
function runsCmd(text) {
  for (const word of text.split(/[\s;&|()"'`]+/)) {
    const base = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1).toLowerCase();
    if (base === 'cmd' || base === 'cmd.exe' || base.endsWith('.bat') || base.endsWith('.cmd')) return true;
  }
  return false;
}
function cmdCaretsApply(text) {
  return (PLATFORM || process.platform) === 'win32' || runsCmd(text);
}

/* Other readings of a command line that are checked as well as the line itself (they only add blocks). */
function foldedReadings(text) {
  const out = [];
  if (text.includes('IFS')) { const f = foldIfs(text); if (f !== text) out.push(f); }
  // cmd.exe's escape character: a caret before a letter is dropped (r^d runs rd). Read with each caret removed.
  if (text.includes('^') && cmdCaretsApply(text)) { const f = text.replace(/\^([^\r\n])/g, '$1'); if (f !== text) out.push(f); }
  return out;
}

function programName(text) {
  return String(text).replace(/^\\+/, '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
}

/* The names a program word that is a glob in its last segment (cu?l, s[h], ba*) could stand for: the downloaders, shells and
   interpreters these rules read, checked by name only. The disk is never read, so the answer does not depend on what is
   installed. DECISION: a glob in command position that could be a download or a shell next to a pipe-to-shell or startup-file
   download shape is read as that program (fails closed: ask), instead of being expanded against the file system. */
const GLOB_PROGRAM_NAMES = [...new Set([...DOWNLOADERS, ...SHELLS, 'python', 'python3', 'node', 'nodejs', 'perl', 'ruby', 'py'])];
function globProgramNames(word) {
  const last = String(word).split(/[\\/]/).pop();
  if (!GLOB_CHARS_RE.test(last)) return [];
  const re = globRegex(last.toLowerCase());
  return re === null ? [] : GLOB_PROGRAM_NAMES.filter((n) => re.test(n));
}
/* A program word that holds a command substitution ($(echo curl), `echo curl`): the program is whatever that prints, which is not
   known, so the word is read as any program (the pipeline rules treat it as a match). */
function substitutionProgram(word, rest) {
  const w = String(word);
  if (w === SUBST_PROGRAM) return true;
  // A word that opens a backtick substitution (`echo curl` or `date`): it closes in this word or in a later word of the command.
  // A lone backtick before a letter is PowerShell's escape (`ConvertFrom-Json), not a substitution.
  return w.startsWith('`') && (w.length > 1 && w.endsWith('`') || rest.some((x) => String(x).includes('`')));
}
/* A $( ) that is the whole program word of a command ($(echo curl) -fsSL URL | sh, curl URL | $(echo sh)) is replaced by one
   placeholder word, and the line is read again (see analyzeText): the scanner reads $( as a group, so the command that follows
   would otherwise have no program. The closing ) is found by counting parentheses outside quotes; an unbalanced one leaves the
   text alone. One pass, resuming after each substitution, so the cost is linear. */
const SUBST_PROGRAM = 'zn-subst-program';
// All the substitutions of a line together are read for at most four times its length (a run of unclosed $( would read to the
// end of the line from each one); a line past that is refused.
function parenEnd(text, from, budget) {
  let depth = 1, quote = '';
  const stop = text.length;
  for (let i = from; i < stop; i++) {
    budget.used++;
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; else if (c === '\\' && quote === '"') i++; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '\\') i++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}
function foldCommandSubst(text) {
  const budget = { used: 0 };
  let out = '', last = 0;
  let idx = text.indexOf('$(');
  while (idx >= 0) {
    let j = idx - 1;
    while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j--;
    let end = -1;
    if (j < 0 || ';|&\n({'.includes(text[j])) {
      end = parenEnd(text, idx + 2, budget);
      if (budget.used > 4 * text.length + 1024) return null; // too long to read: the caller refuses the line
      if (end >= 0 && end + 1 < text.length && !/[\s;|&)]/.test(text[end + 1])) end = -1;
    }
    if (end >= 0) { out += text.slice(last, idx) + SUBST_PROGRAM; last = end + 1; idx = text.indexOf('$(', last); }
    else idx = text.indexOf('$(', idx + 2);
  }
  return last === 0 ? text : out + text.slice(last);
}

/* ONE normalisation for the program name that starts a command or process substitution ($(...), <(...), `...`): quotes
   ('curl', c"u"rl), ANSI-C quoting ($'curl'), backslashes and line continuations (cu\<newline>rl) are removed, and a glob that
   could name a downloader (/usr/bin/cu?l) becomes that downloader. The patterns for a shell that reads a substitution then
   see the plain name. One pass: a word is read for at most SUBST_WORD_MAX characters and the scan resumes after it, so the
   cost stays linear in the text. */
const SUBST_START_RE = /\$\(|<\(|`/g;
const SUBST_WORD_MAX = 256;
const SUBST_DL_GLOB_NAMES = ['curl', 'wget', 'xh', 'xhs', 'http', 'https'];
function substWord(text, from) {
  let i = from, value = '', glob = false;
  const lim = Math.min(text.length, from + SUBST_WORD_MAX);
  while (i < lim) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ')' || c === ';' || c === '|' || c === '&' || c === '<' || c === '>' || c === '`') break;
    if (c === '$') {
      if (text[i + 1] !== "'") return null; // $( ) or a variable: the program is not a plain word
      const j = text.indexOf("'", i + 2);
      let k = i + 2;
      while (k < text.length && text[k] !== "'") k += text[k] === '\\' ? 2 : 1;
      if (j < 0 || k >= lim) return null;
      const dec = policyModule()._decodeAnsiC(text.slice(i, k + 1));
      value += dec.slice(1, -1).replace(/'\\''/g, "'");
      i = k + 1;
    } else if (c === "'" || c === '"') {
      const j = text.indexOf(c, i + 1);
      if (j < 0 || j >= lim) return null;
      const body = text.slice(i + 1, j);
      if (c === '"' && /[$`\\]/.test(body)) return null;
      value += body;
      i = j + 1;
    } else if (c === '\\') {
      if (i + 1 >= text.length) return null;
      if (text[i + 1] !== '\n') value += text[i + 1];
      i += 2;
    } else {
      if (c === '*' || c === '?' || c === '[') glob = true;
      value += c; i++;
    }
  }
  if (i >= lim && i < text.length && !/[\s);|&<>`]/.test(text[i])) return null;
  return { end: i, value, glob };
}
function foldSubstProgram(text) {
  let out = '', last = 0;
  SUBST_START_RE.lastIndex = 0;
  for (let m = SUBST_START_RE.exec(text); m !== null; m = SUBST_START_RE.exec(text)) {
    let i = m.index + m[0].length;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
    const w = substWord(text, i);
    if (w === null || w.end === i) continue;
    let v = w.value;
    if (w.glob) {
      const slash = v.lastIndexOf('/');
      const re = globRegex(v.slice(slash + 1).toLowerCase());
      const hit = re === null ? undefined : SUBST_DL_GLOB_NAMES.find((n) => re.test(n));
      if (hit === undefined) continue;
      v = v.slice(0, slash + 1) + hit;
    }
    if (v === text.slice(i, w.end) || v === '') continue;
    out += text.slice(last, i) + v;
    last = w.end;
    SUBST_START_RE.lastIndex = w.end;
  }
  return last === 0 ? text : out + text.slice(last);
}
/* Whether a shell reads a download from a substitution, in the text as written or with the substitution's program name normalised. */
function substDownloadRuns(text, bare) {
  if (SHELL_RUNS_DOWNLOAD_RE.test(text) || SOURCE_DOWNLOAD_RE.test(bare) || SHELL_STDIN_DOWNLOAD_RE.test(text) || SHELL_HEREDOC_DOWNLOAD_RE.test(text)) return true;
  if (!(text.includes('$(') || text.includes('<(') || text.includes('`'))) return false;
  const f = foldSubstProgram(text);
  if (f === text) return false;
  const fb = f.length > QUOTE_SCAN_MAX ? f : f.replace(QUOTED_RE, "''");
  return SHELL_RUNS_DOWNLOAD_RE.test(f) || SOURCE_DOWNLOAD_RE.test(fb) || SHELL_STDIN_DOWNLOAD_RE.test(f) || SHELL_HEREDOC_DOWNLOAD_RE.test(f);
}

/* The source text of a scanned word. The scanner ends a word one character early when it ends in an escaped
   character (the word a; written a\;), so that character is added back. */
function rawWord(rest, w) {
  const raw = rest.slice(w.start, w.end);
  let n = 0; // a run of backslashes at the end, counted from the end (a regular expression here is quadratic)
  while (n < raw.length && raw[raw.length - 1 - n] === '\\') n++;
  return n % 2 === 1 && w.end < rest.length ? raw + rest[w.end] : raw;
}

/* Inside `...` or ${...} a > is not split off (state tracks both across the words of one simple command).
   A word with an unquoted > after other text is the text and a redirect of its own (echo x>/dev/sda is x and >/dev/sda).
   A file descriptor in front (2>) stays with the operator, and so does a > that follows another > (>>). Read on the raw
   source, so a quoted or escaped > is not one. */
function splitGlued(raw, word, posix, state) {
  if (!raw.includes('>') && !raw.includes('`') && !raw.includes('${') && !(state.brace > 0 && raw.includes('}'))) return [word];
  const { scanFirstCommand } = policyModule();
  const pieces = [];
  let quote = null;
  let from = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote === "'") { if (ch === "'") quote = null; continue; }
    if (ch === '\\') { i++; continue; }
    if (quote === '"') { if (ch === '"') quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '`') { state.backtick = !state.backtick; continue; }
    if (ch === '$' && raw[i + 1] === '{') { state.brace++; continue; }
    if (ch === '}' && state.brace > 0) { state.brace--; continue; }
    if (ch !== '>' || raw[i + 1] === '(' || state.backtick || state.brace > 0) continue;
    if (/^\d*>*$/.test(raw.slice(from, i))) continue;
    pieces.push(raw.slice(from, i));
    from = i;
  }
  if (!pieces.length) return [word];
  pieces.push(raw.slice(from));
  return pieces.flatMap((p) => { const w = scanFirstCommand(p, posix).words; return w.length ? w : [{ text: '' }]; });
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
    // Where each word has an unquoted $ (its expansion is split on blanks); null when no word has one.
    // Open `...` and ${...} carry over from one word to the next, as in the scanner of the Python port.
    const gstate = { backtick: false, brace: 0 };
    const glued = scan.words.flatMap((w) => splitGlued(rawWord(rest, w), w, posix, gstate));
    const dollars = glued.some((w) => w.dollars) ? glued.map((w) => w.dollars || null) : null;
    const entry = { words: glued.map((w) => w.text), dollars, sep, raw: raw.includes('`') || (raw.includes('$(') && raw.includes('"')) ? raw : '', opens: 0 };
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

// Programs that run a command given as a string, the way sh -c does: runuser -c, flock -c, script -c, su --command=, sg GROUP CMD.
const CMD_STRING_LAUNCHERS = new Set(['runuser', 'flock', 'script', 'sg', 'su']);
const CMD_CLUSTER_RE = /^-[A-Za-z]*c[A-Za-z]*$/;
// Programs that run the words after their options as a command line (watch, parallel up to its ::: list).
const CMD_JOIN_LAUNCHERS = new Set(['watch', 'parallel']);
// Programs that print their words or only look at them: a later word that names rm here is text, not a command.
const TEXT_HEADS = new Set(['echo', 'printf', 'cat', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'man', 'which', 'whereis', 'type', 'ls', 'head', 'tail',
  'less', 'more', 'wc', 'diff', 'sort', 'uniq', 'tee', 'touch', 'mkdir', 'cp', 'mv', 'ln', 'git', 'npm', 'npx', 'yarn', 'pnpm', 'pip', 'pip3',
  'cargo', 'make', 'apt', 'apt-get', 'dpkg', 'brew', 'sed', 'awk', 'test', '[', 'read', 'alias', 'stat', 'file', 'realpath', 'basename', 'dirname']);

/* The command strings that the launcher at args[i] runs (name = its program name). */
function launcherStrings(args, i, name) {
  const out = [];
  const add = (s) => { if (typeof s === 'string' && s.trim() !== '') out.push(s); };
  if (name === 'sg') {
    // sg [-] GROUP [[-c] COMMAND]
    let j = i + 1;
    if (args[j] === '-') j++;
    j++;
    if (args[j] === '-c') j++;
    if (j < args.length) add(args.slice(j).join(' '));
    return out;
  }
  let positional = 0;
  for (let j = i + 1; j < args.length; j++) {
    const t = args[j];
    if (t === '--') break;
    if (t.startsWith('--command=')) add(t.slice(10));
    else if (t.startsWith('--session-command=')) add(t.slice(18));
    else if (t === '--command' || t === '--session-command') { add(args[j + 1]); j++; }
    else if (/^--/.test(t)) { if (name === 'flock' && /^--(?:timeout|wait|conflict-exit-code)$/.test(t)) j++; }
    else if (t.length > 1 && t.startsWith('-')) {
      if (CMD_CLUSTER_RE.test(t)) { add(args[j + 1]); j++; }
      else if (name === 'flock' && /^-[wE]$/.test(t)) j++;
    } else if (name === 'flock' && ++positional >= 2) break;
  }
  return out;
}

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
  // Command strings of launchers (runuser -c, flock -c, script -c, su --command=, sg GROUP CMD, watch CMD): read as sh -c strings.
  const strings = [];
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
    if (CMD_STRING_LAUNCHERS.has(name)) strings.push(...launcherStrings(args, i, name));
    if (P.WRAPPER_NAMES.has(name)) {
      i = P.skipWrapper(args, i, name, chain);
      if (CMD_JOIN_LAUNCHERS.has(name) && i < args.length) {
        let end = args.length;
        if (name === 'parallel') { const m = args.findIndex((w, x) => x >= i && /^:::?:?$/.test(w)); if (m >= 0) end = m; }
        if (end > i) strings.push(args.slice(i, end).join(' '));
      }
      continue;
    }
    break;
  }
  return { args: args.slice(i), dir: dirs.length ? dirs : null, splits, splitTail: splitEnd >= 0 ? args.slice(splitEnd) : [], overflow, unsure: chain.unsure, strings, all: first >= 0 ? args.slice(first) : args };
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
  let raw = String(word);
  if ((PLATFORM || process.platform) === 'win32') {
    // MSYS, Cygwin, WSL, extended-length and admin-share spellings name the drive path; a device path that names no
    // drive could be any volume's root, so it counts as the root (fail closed).
    const spelled = normalizeWin32Spelling(raw);
    if (spelled.unresolved) return 'root';
    raw = dropStreamsAndDots(spelled.text);
  }
  let t = raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (!t) return '';
  t = resolveDots(t, depth);
  const written = t;
  // The same path without its trailing "/", "/*" and "/.", for the glob check below (/us*/ and /us*/* name /us*).
  let bare = t;
  for (let n = 0; n < 4; n++) {
    const s = bare.replace(/\/(?:\*|\.\*|\.|\{\*,\.\*\})?$/, '');
    if (s === bare) break;
    bare = s;
  }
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
  // A glob that can name a top-level system folder (/us*, /ho?e, /[eu]*): the shell expands it to every match.
  if ((written.startsWith('/') && globCouldMatch(written, SYSTEM_SAMPLES)) || (bare.startsWith('/') && globCouldMatch(bare, SYSTEM_SAMPLES))) return 'system';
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
  // A target made by a backtick substitution is not known: every word from it to the end of the command is read with its
  // backticks removed, so `echo /dev/sda` is the device it names.
  const substituted = (from) => {
    if (!words[from].includes('`')) return;
    for (let k = from; k < words.length; k++) out.push(words[k].replace(/`/g, ''));
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d*>>?\|?$/.test(w)) { if (i + 1 < words.length) { out.push(words[i + 1]); substituted(i + 1); } continue; }
    const m = /^\d*>>?\|?(.+)$/.exec(w);
    if (m) { out.push(m[1]); substituted(i); }
  }
  return out;
}

/* The interpreter family of a program name ('py', 'node', 'perl', 'ruby'), or ''. */
function interpreterKind(head) {
  if (!INTERPRETER_RE.test(head)) return '';
  if (head.startsWith('py')) return 'py';
  for (const kind of ['node', 'perl', 'ruby']) if (head.startsWith(kind)) return kind;
  return head;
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
      // Python takes one -c; whatever follows is the argument list of that code. Node and the others read every code argument.
      if (kind === 'py') break;
      continue;
    }
    const m = kind === 'node' ? /^--(?:eval|print)=([\s\S]*)$/.exec(w) : null;
    if (m) { out.push(m[1]); continue; }
    if (def.skip.has(w)) i++;
  }
  return out;
}

/* 'rm_root_home' when the first argument of a delete call names the home folder, the root or a system folder; the
   overflow refusal when it is a literal still open where the text read ends (cut: the code goes on past the tail). */
function protectedArgument(tail, cut = false) {
  let t = tail.replace(/^\s{0,20}/, '');
  const wrap = OI_PATH_WRAP_RE.exec(t);
  if (wrap) t = t.slice(wrap[0].length);
  const home = OI_HOME_RE.exec(t);
  if (home) return /^\s{0,20}(?:[,)}\]]|$)/.test(t.slice(home[0].length)) ? 'rm_root_home' : null;
  const lit = OI_LITERAL_RE.exec(t);
  if (!lit) return cut && OI_OPEN_LITERAL_RE.test(t) ? OVERFLOW : null;
  return dangerousPath(lit[2].replace(OI_ENV_HOME_RE, '~')) ? 'rm_root_home' : null;
}

/* The first argument of a delete call, then a path= keyword argument after other keyword arguments. */
function deleteTarget(tail, cut) {
  const hit = protectedArgument(tail, cut);
  if (hit) return hit;
  let span = tail.slice(0, OI_KWARG_SPAN);
  const end = OI_KWARG_END_RE.exec(span);
  if (end) span = span.slice(0, end.index);
  for (const k of span.matchAll(OI_KWARG_RE)) {
    const h = protectedArgument(tail.slice(k.index + k[0].length), cut);
    if (h) return h;
  }
  return null;
}

/* 'rm_root_home' when interpreter code calls a recursive delete on the home folder, the root or a system folder; the
   overflow refusal when its path literal is longer than the text read. */
function codeDeletesProtected(code) {
  // Each run of whitespace reads as one space (or one line break), so no amount of padding moves the path out of reach.
  code = code.replace(/\s+/g, (w) => (/[\r\n]/.test(w) ? '\n' : ' '));
  for (const m of code.matchAll(OI_CALL_RE)) {
    const name = m[1];
    if (OI_NEEDS_PAREN.has(name) && !m[2]) continue;
    const from = m.index + m[0].length;
    const tail = code.slice(from, from + OI_WINDOW);
    const hit = deleteTarget(tail, from + OI_WINDOW < code.length);
    if (hit === OVERFLOW) return hit;
    if (hit && (!OI_NEEDS_RECURSIVE.has(name) || (tail.includes('recursive') && OI_RECURSIVE_RE.test(tail)))) return hit;
  }
  for (const m of code.matchAll(OI_GLOB_RE)) {
    const from = m.index + m[0].length;
    const hit = protectedArgument(code.slice(from, from + OI_WINDOW), from + OI_WINDOW < code.length);
    if (hit) return hit;
  }
  return null;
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

// Most word lists one brace-expanded command is read as; more is refused when a word of it is a program these rules read.
const MAX_BRACE_LISTS = 64;
const MAX_BRACE_WORDS = 256;
// One word may list up to 4096 alternatives, because a word such as sh{,,,,,,} has many that are all the same word (sh) and
// is read once; a word past that is read by the pipeline rules as a match. Across one command line the alternatives listed
// for all its words may not exceed MAX_BRACE_WORK: a line past it is refused, not read.
const WIDE_BRACE_ALTS = 4096;
const MAX_BRACE_WORK = 4096;
const BRACE_BUDGET = Symbol('brace-budget');
let BRACE_WORK = 0;
// Set when a command of the line has a word that cannot be listed and may run a program these rules read: a line no rule
// names is then refused instead of allowed.
let BRACE_UNLISTED = false;
let BRACE_SEEN = new Map();
let SHELL_SEEN = new Map();
// flatBraceWords() when the words the shell makes of a command are too many to list.
const BRACE_OVER = Symbol('brace-over');

/* Whether some word of the command, in any of its brace alternatives, is a program these rules read (the head word may itself be a brace list). */
function braceWordsRead(words) {
  return words.some((w) => {
    const alts = braceAltsWide(w);
    return alts !== null && alts.some((a) => headIsRead(programName(a)));
  });
}

/* Whether a command with a word that has too many brace alternatives to list may run a program these rules read. Such a
   word may be any word: it may name the program when it stands where the program goes (first, after assignments and
   keywords only, or anywhere after a wrapper such as sudo or env), and it may name any target. So the command is read when
   a listed word names a program these rules read, or when an unlisted word may be the program itself. */
function unlistedWordsRead(words, alts) {
  if (braceWordsRead(words)) return true;
  let lead = true; // no word that runs as the program has been seen yet
  let wrapped = false; // a wrapper came earlier: a later word may be the program it runs
  for (let i = 0; i < words.length; i++) {
    const a = alts[i];
    if (a === null) {
      if (lead || wrapped) return true;
      continue;
    }
    if (a.some((x) => isWrapperName(programName(x)))) wrapped = true;
    if (!a.every((x) => ASSIGN_RE.test(x) || SHELL_KEYWORDS.has(x) || x === 'function' || x === 'coproc')) lead = false;
  }
  return false;
}

function isWrapperName(name) {
  return WRAPPERS.has(name) || policyModule().WRAPPER_NAMES.has(name);
}

/* The alternatives of a word with brace lists. A word with more alternatives than the usual limit is expanded again with a
   wider one, because most of them are the same word (sh{,,,,,,} is sh); null when it still cannot be listed (the pipeline
   rules read such a word as a match). */
function braceAltsWide(w) {
  if (!w.includes('{')) return [w];
  // A word is listed once per line, however many rules look at it, and spends the budget once.
  if (BRACE_SEEN.has(w)) return BRACE_SEEN.get(w);
  const alts = braceAlts(w) || policyModule().expandBraces(expandSequences(String(w)), WIDE_BRACE_ALTS);
  // The wide limit bounds one word; this shared budget bounds the whole line, so many brace words cannot add up to unbounded work.
  BRACE_WORK += alts === null ? MAX_BRACE_WORDS : alts.length;
  if (BRACE_WORK > MAX_BRACE_WORK) throw BRACE_BUDGET;
  BRACE_SEEN.set(w, alts);
  return alts;
}

/* A command with brace lists in its head or its targets is read once for every word list the shell expands it to, as well as written. */
/* The words of a command as the shell runs it: every brace list put in place as separate words, in the shell's order and
   with repeats ({curl,-o,F,URL} is curl -o F URL, rm{,} -rf / is rm rm -rf /, env{,} rm is env env rm). null when it has
   none or when that changes nothing; BRACE_OVER when a word holds a brace list and there are too many. */
function flatBraceWords(words) {
  if (!words.some((w) => w.includes('{'))) return null;
  const flat = [];
  let listed = false; // some word holds a brace list (a plain "{" keyword does not)
  for (const w of words) {
    const list = shellBraceWords(w);
    if (list === null) return BRACE_OVER;
    if (list.length !== 1 || list[0] !== w) listed = true;
    if (flat.length <= MAX_BRACE_WORDS) for (const x of list) flat.push(x);
  }
  if (!listed) return null;
  return flat.length > MAX_BRACE_WORDS ? BRACE_OVER : flat;
}

/* The words the shell makes of one word (an empty one is dropped), listed once per line and counted in the line's budget. */
function shellBraceWords(w) {
  if (!w.includes('{')) return [w];
  if (SHELL_SEEN.has(w)) return SHELL_SEEN.get(w);
  // The empty words the shell drops are left out before the limit is applied ({,}{,}{,}{,}{,}{,}{,} rm is rm).
  const out = policyModule().braceWords(expandSequences(String(w)), MAX_BRACE_WORDS, 0, true);
  BRACE_WORK += out ? out.length : 0;
  if (BRACE_WORK > MAX_BRACE_WORK) throw BRACE_BUDGET;
  SHELL_SEEN.set(w, out);
  return out;
}

function checkSimple(words, depth, known, rc = 0) {
  if (words.some((w) => w.includes('{'))) {
    const alts = words.map(braceAltsWide);
    // A word that cannot be listed is not read only as written: when the command may run a program these rules read, the
    // line is refused (unless a rule names it first), because that word may be the program or a protected target.
    if (alts.includes(null) && unlistedWordsRead(words, alts)) BRACE_UNLISTED = true;
    let total = 1;
    let over = false;
    for (const a of alts) {
      if (a === null) continue;
      total *= a.length;
      if (total > MAX_BRACE_LISTS) { over = true; break; }
    }
    if (over) {
      if (braceWordsRead(words) && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
    } else if (total > 1 && !alts.includes(null)) {
      // The shell puts every alternative of a word in its place as a word of its own: {a,b,c} is three words. Read that
      // list first, then each alternative of each word on its own (the reading the pipeline rules use for a head).
      const flat = alts.flat();
      if (flat.length <= MAX_BRACE_WORDS) {
        const hitFlat = checkSimpleWords(flat, depth, known, rc);
        if (hitFlat) return hitFlat;
      } else if (braceWordsRead(words) && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
      const idx = alts.map(() => 0);
      for (let n = 0; n < total; n++) {
        const hit = checkSimpleWords(alts.map((a, i) => a[idx[i]]), depth, known, rc);
        if (hit) return hit;
        for (let i = idx.length - 1; i >= 0; i--) { if (++idx[i] < alts[i].length) break; idx[i] = 0; }
      }
    }
  }
  return checkSimpleWords(words, depth, known, rc);
}

function checkSimpleWords(words, depth, known, rc = 0) {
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
  // runuser -c "CMD", flock LOCK -c "CMD", script -c "CMD", su --command=CMD, sg GROUP "CMD", watch "CMD": read like sh -c strings.
  if (un.strings.length && depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
  for (const s of un.strings) {
    const sh = analyze(s, depth + 1, known, false, rc);
    if (sh) return sh;
  }
  if (!args.length) return null;
  const hit = checkHead(args, depth, known, rc);
  if (hit) return hit;
  // A program zn does not know, followed by a program it reads: it may be a wrapper that is not in the tables, so the later
  // words are read as commands too (unless the leading program only prints or looks at its words, like echo or grep).
  const lead = programName(args[0]);
  if (!un.unsure && args.length > 1 && !/[{}]/.test(args[0]) && !headIsRead(lead) && !TEXT_HEADS.has(lead)) return checkLaterHeads(args, depth, known, rc);
  if (!un.unsure) return hit;
  // From the first wrapper on, so a word skipped as an option's value is read as a possible command as well.
  return checkLaterHeads(un.all, depth, known, rc);
}

/* The text of a here-string (sh <<< 'CMD'), or null when the shell has none or reads a script file instead. */
function hereStringText(rest) {
  const k = rest.findIndex((w) => w.startsWith('<<<'));
  if (k < 0 || rest.slice(0, k).some((w) => !w.startsWith('-'))) return null;
  if (rest[k] === '<<<') return k + 1 < rest.length ? rest[k + 1] : null;
  return rest[k].slice(3);
}

/* -EncodedCommand as PowerShell accepts it: - or / and then -ec or any prefix of the name, in any case. */
function isEncodedCommandFlag(w) {
  if (!/^[-/][a-z]+$/i.test(w)) return false;
  const f = w.slice(1).toLowerCase();
  return f === 'ec' || 'encodedcommand'.startsWith(f);
}

// The longest -EncodedCommand value that is decoded; a longer one is refused (pwsh on Linux or macOS takes about 128 KB).
const ENCODED_MAX = 100000;

/* The PowerShell text of an -EncodedCommand value (base64 of UTF-16LE), or null when it is not base64. */
function decodeEncodedCommand(b64) {
  if (!/^[A-Za-z0-9+/]{4,}={0,2}$/.test(b64) || b64.length > ENCODED_MAX) return null;
  return Buffer.from(b64, 'base64').toString('utf16le');
}

/* Whether the rules below read a command with this program name as its head. */
function headIsRead(name) {
  return RM_HEADS.has(name) || DISK_TOOLS.test(name) || SHELLS.has(name) || POWERSHELLS.has(name) || name === 'su' || name === 'eval' ||
    name === 'cmd' || name === 'find' || PERM_HEADS.has(name) || name === 'dd' || DISK_HEADS.has(name) || name === 'icacls' || name === 'takeown' || Boolean(interpreterKind(name));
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

// Folders whose files are the system: a partition table backup is not written into them.
const SYSTEM_FILE_DIRS = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/proc', '/sbin', '/sys', '/usr', '/System', '/Library'];

/* sgdisk -b FILE, -bFILE, --backup=FILE and --backup FILE write the partition table to FILE: a device or a system path as FILE is overwritten. */
function sgdiskBackupHit(rest) {
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    let target = null;
    if (w === '-b' || w === '--backup') target = rest[i + 1];
    else if (w.startsWith('--backup=')) target = w.slice(9);
    else if (/^-b./.test(w)) target = w.slice(2);
    if (target === null) continue;
    if (target === undefined) return true;
    const t = String(target).replace(/\\/g, '/');
    if (isBlockDevice(t) || dangerousPathAt(t, 0) || SYSTEM_FILE_DIRS.some((d) => t === d || t.startsWith(d + '/'))) return true;
  }
  return false;
}

/* A disk tool whose command changes a device: tee or cp to it, a partition editor, cryptsetup, nvme or diskutil. A read-only
   form (fdisk -l, parted DEV print, sgdisk -p, cryptsetup luksDump, nvme list, diskutil list) and a plain file instead of a device are allowed. */
function diskToolHit(head, rest) {
  const ops = operands(rest, head);
  const dev = ops.some((w) => isBlockDevice(w));
  const has = (set) => ops.some((w) => set.has(w.toLowerCase()));
  if (head === 'tee') return dev;
  if (head === 'cp') return ops.length >= 2 && isBlockDevice(ops[ops.length - 1]);
  if (head === 'ddrescue') return ops.length >= 2 && isBlockDevice(ops[1]);
  if (head === 'dcfldd' || head === 'dc3dd') return rest.some((w) => w.startsWith('of=') && isBlockDevice(w.slice(3)));
  if (PART_LIST_OPTS[head]) return dev && !partListOnly(head, rest);
  if (PART_READ_RE[head]) return dev && !rest.some((w) => PART_READ_RE[head].test(w));
  if (head === 'sgdisk') return sgdiskBackupHit(rest) || (dev && rest.some((w) => w.startsWith('-') && !SGDISK_READ_RE.test(w)));
  if (head === 'parted') return dev && has(PARTED_WRITE);
  if (head === 'cryptsetup') return dev && has(CRYPT_WRITE);
  if (head === 'nvme') return dev && has(NVME_WRITE);
  if (head === 'diskutil') return has(DISKUTIL_WRITE) && ops.some((w) => isBlockDevice(w) || /^r?disk\d+(?:s\d+)*$/i.test(w));
  return false;
}

/* find ... -exec chmod / chown / chgrp / setfacl / chattr {} over the root, a system folder or (a world-writable chmod) the home folder. */
function findPermHit(child, paths, known, filtered, fromRoot) {
  const a = unwrap(child);
  const prog = programName(a[0] || '');
  if (!PERM_HEADS.has(prog)) return false;
  const kinds = paths.map((w) => dangerousPath(fromCwd(known, w)));
  if (kinds.some((k) => k === 'root' || k === 'system') && (!filtered || fromRoot)) return true;
  return prog === 'chmod' && kinds.includes('home') && worldWritable(operands(a.slice(1), prog)[0] || '');
}

/* icacls and takeown on the root of a drive, a system folder or (a grant to everyone) the user folder, over everything below it. */
function winPermHit(head, rest, known) {
  if (head === 'takeown') {
    const f = rest.findIndex((w) => /^\/f$/i.test(w));
    const kind = f >= 0 && f + 1 < rest.length ? dangerousPath(fromCwd(known, rest[f + 1])) : '';
    return (kind === 'root' || kind === 'system') && rest.some((w) => /^\/r$/i.test(w));
  }
  if (!rest.length || !rest.some((w) => ICACLS_MUTATE_RE.test(w))) return false;
  const kind = dangerousPath(fromCwd(known, rest[0]));
  const deep = rest.some((w) => /^\/t$/i.test(w));
  if (kind === 'root' || kind === 'system') return deep || rest.some((w) => /\((?:OI|CI)\)/i.test(w));
  return kind === 'home' && deep && rest.some((w) => ICACLS_BROAD_RE.test(w));
}

/* The rules for one simple command whose head is args[0]. */
function checkHead(args, depth, known, rc = 0) {
  const head = programName(args[0]);
  const rest = args.slice(1);

  // Shell code inside the command: sh -c "...", eval "...", pwsh -Command "...", cmd /c "...", su -c "..."
  let code = null;
  if (SHELLS.has(head) || head === 'su') {
    const k = rest.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
    if (k >= 0 && k + 1 < rest.length) code = rest[k + 1];
    // sh <<< 'CMD': a here-string is the program the shell reads from stdin, like a here-document.
    else if (k < 0 && SHELLS.has(head)) code = hereStringText(rest);
  } else if (head === 'eval') {
    code = rest.join(' ');
  } else if (head === 'iex' || head === 'invoke-expression') {
    // iex "CMD": the string is PowerShell code.
    code = rest.filter((w) => !/^-command$/i.test(w)).join(' ');
  } else if (POWERSHELLS.has(head)) {
    const k = rest.findIndex((w) => /^-c(?:ommand)?$/i.test(w));
    if (k >= 0) code = rest.slice(k + 1).join(' ');
    else {
      // -EncodedCommand, any prefix of it from -e (-en, -enc...) and -ec, also with a slash: the program is base64 of UTF-16LE text.
      const e = rest.findIndex(isEncodedCommandFlag);
      if (e >= 0 && e + 1 < rest.length) {
        // A value too long to decode is refused, not skipped: its program would not be read.
        if (rest[e + 1].length > ENCODED_MAX && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
        code = decodeEncodedCommand(rest[e + 1]);
      }
    }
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
  // The code is a download in a substitution: python3 -c "$(curl URL)" runs what was downloaded.
  if (kind && on('pipe_to_shell') && interpreterCode(kind, rest).some((c) => /^\s*(?:\$\(|`)/.test(c) && DOWNLOAD_SUBST_RE.test(c))) return 'pipe_to_shell';
  if (kind && on('rm_root_home')) {
    for (const c of interpreterCode(kind, rest)) {
      const hit = codeDeletesProtected(c);
      if (hit) return hit;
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
      if (j > i + 1 && findPermHit(child, paths.length ? paths : ['.'], known, filtered, fromRoot) && on('perm_root')) return 'perm_root';
      let hit = null;
      if (j > i + 1) hit = /^-(?:execdir|okdir)$/.test(rest[i]) ? checkExecdir(child, depth, known, paths.length ? paths : ['.'], rc) : checkChild(child, depth, known, rc);
      if (hit) return hit;
      i = j;
    }
  }
  if (PERM_HEADS.has(head)) {
    if (rest.some((w) => /^-[A-Za-z]*R[A-Za-z]*$/.test(w) || w === '--recursive')) {
      const ops = operands(rest, head);
      const mode = ops[0] || '';
      // setfacl and chattr take their spec (u:x:rwx, +i) among the operands, so every operand is a possible target.
      const targets = (head === 'setfacl' || head === 'chattr' ? ops : ops.slice(1)).map((w) => dangerousPath(fromCwd(known, w))).filter(Boolean);
      if ((targets.includes('root') || targets.includes('system')) && on('perm_root')) return 'perm_root';
      if ((head === 'chmod' && targets.includes('home') && worldWritable(mode)) && on('perm_root')) return 'perm_root';
    }
  }
  if (head === 'dd') {
    if ((rest.some((w) => w.startsWith('of=') && isBlockDevice(w.slice(3)))) && on('disk_overwrite')) return 'disk_overwrite';
  }
  if (DISK_HEADS.has(head) && diskToolHit(head, rest) && on('disk_overwrite')) return 'disk_overwrite';
  if ((head === 'icacls' || head === 'takeown') && winPermHit(head, rest, known) && on('perm_root')) return 'perm_root';
  if ((DISK_TOOLS.test(head) && rest.some((w) => isBlockDevice(w))) && on('disk_overwrite')) return 'disk_overwrite';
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

/* The files a downloader saves to: the word after an output flag, or the value glued to it (-o/tmp/x, -so/tmp/x, --output=/tmp/x). */
function downloadTargets(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (i > 0 && outFlag(words[i - 1])) { out.push(w); continue; }
    const m = /^(?:--output(?:-document)?|-outf?(?:i(?:l(?:e)?)?)?)[=:]([\s\S]*)$/i.exec(w) || /^-[A-Za-z]*?[oO]([\s\S]+)$/.exec(w);
    if (m) out.push(m[1]);
  }
  return out;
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
const RC_NAME_RE = /^(?:\.(?:bashrc|bash_profile|bash_login|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv|zlogin|zlogout|kshrc|mkshrc|cshrc|tcshrc|login|logout|xprofile|xinitrc|xsession|xsessionrc|inputrc)|authorized_keys2?|config\.fish)$/;
// rc mode, passed down the calls as rc: 0 normal; 1: protected names count in any folder; 2: also any relative target that names a folder

const RC_GLOB_NAMES = ['.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.bash_aliases', '.profile', '.zshrc', '.zprofile', '.zshenv', '.zlogin',
  '.zlogout', '.kshrc', '.mkshrc', '.cshrc', '.tcshrc', '.login', '.logout', '.xprofile', '.xinitrc', '.xsession', '.xsessionrc', '.inputrc'];
/* A glob in the last name of a path that can stand for a startup file (~/.bash*, ~/.bash?c, ~/.z[s]hrc). A name that
   starts with a dot is matched only by a pattern that starts with a dot, as the shell does. */
function rcGlobMatches(w) {
  const last = String(w).replace(/\\/g, '/').split('/').pop();
  if (!GLOB_CHARS_RE.test(last) || last.replace(/[*?[\]]/g, '').length < 1) return false;
  const test = globTester(last);
  if (RC_GLOB_NAMES.some((n) => test(n) && last[0] === '.')) return true;
  // The key file of ssh is a startup file only in a .ssh folder.
  return /(?:^|\/)\.ssh\/[^/]*$/.test(String(w).replace(/\\/g, '/')) && (test('authorized_keys') || test('authorized_keys2'));
}

function isRcTarget(w, rc = 0) {
  const alts = braceAlts(w);
  return alts === null || alts.some((a) => isRcPath(a) || rcGlobMatches(a)) || (rc === 2 && alts.some((a) => !ANCHORED_RE.test(a) && /[\\/]/.test(a))) || (rc > 0 && alts.some((a) => RC_NAME_RE.test(String(a).replace(/\\/g, '/').split('/').pop())));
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
    const names = (alts || [String(a[0])]).map(programName);
    // A glob in the program word may name a downloader or a shell (see globProgramNames); a substitution makes it unknown.
    for (const x of alts || [String(a[0])]) for (const g of globProgramNames(x)) if (!names.includes(g)) names.push(g);
    return { args: a, head: names[0], names, overflow: alts === null || (a.length > 0 && substitutionProgram(a[0], a.slice(1))), dir: segmentDir(known, un.dir) };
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
        // PowerShell writers: Add-Content $PROFILE, Set-Content -Path $PROFILE, Out-File -Append $PROFILE.
        else if (PS_WRITERS.has(heads[j].head) && !w.startsWith('-') && i > 0) target = w;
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
    for (const t of redirectTargets(s.words)) if ((isBlockDevice(t)) && on('disk_overwrite')) return 'disk_overwrite';
  }
  // A download saved straight onto a block device: curl -o /dev/sda, curl -o/dev/sda, wget -O/dev/sda, --output=/dev/sda.
  for (let j = 0; j < pipe.length; j++) {
    if (!heads[j].names.some((n) => DOWNLOADERS.has(n))) continue;
    for (const t of downloadTargets(pipe[j].words)) if (isBlockDevice(t) && on('disk_overwrite')) return 'disk_overwrite';
  }
  return null;
}

// The rules the current call looks for (null = all six). Set by checkCommand and denial; the check is synchronous.
let ENABLED = null;
function on(rule) { return ENABLED === null || ENABLED.has(rule); }

const PRINTED_TOO_LONG = Symbol('printed-too-long');
/* The text an echo or printf prints, or null when the words are not one of them (PRINTED_TOO_LONG past MAX_CHARS). */
function printedText(words) {
  const a = unwrapDir(stripRedirects(words)).args;
  if (!a.length) return null;
  const name = programName(a[0]);
  let rest = a.slice(1);
  const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\t/g, ' ').replace(/\\r/g, '');
  if (name === 'echo') {
    while (rest.length && /^-[neE]+$/.test(rest[0])) rest = rest.slice(1);
    return unescape(rest.join(' '));
  }
  if (name !== 'printf') return null;
  if (rest[0] === '--') rest = rest.slice(1);
  if (!rest.length) return null;
  const fmt = rest[0];
  const args = rest.slice(1);
  if (!fmt.includes('%')) return unescape(fmt);
  // The format is used again until the arguments are used up, as printf does. No argument is dropped: past MAX_CHARS of
  // printed text the result is PRINTED_TOO_LONG (the line is refused), not cut.
  const out = [];
  let size = 0;
  let n = 0;
  for (;;) {
    const before = n;
    const piece = fmt.replace(/%[-+ #0-9.]*[sbqdi]/g, () => (n < args.length ? args[n++] : '')).replace(/%%/g, '%');
    size += piece.length;
    if (size > MAX_CHARS) return PRINTED_TOO_LONG;
    out.push(piece);
    // A format with no conversion uses no argument: printf prints it once.
    if (n >= args.length || n === before) break;
  }
  return unescape(out.join(''));
}

/* A shell that reads its program from stdin (no -c, -n or script file; -s or - given, or no operand). */
function readsProgramFromStdin(words) {
  const a = unwrapDir(stripRedirects(words)).args;
  if (!a.length || !SHELLS.has(programName(a[0]))) return false;
  const rest = a.slice(1);
  if (rest.some((w) => /^-[A-Za-z]*[cn][A-Za-z]*$/.test(w))) return false;
  const files = rest.filter((w) => !w.startsWith('-'));
  return !files.length || rest.includes('-s') || rest.includes('-');
}

/* echo 'CMD' | sh, printf '...' | bash -s: the text printed is the program the shell reads, so it is read like a sh -c string. */
function checkPrintedToShell(pipe, depth, known, rc) {
  for (let j = 1; j < pipe.length; j++) {
    if (!readsProgramFromStdin(pipe[j][0].words)) continue;
    const text = printedText(pipe[j - 1][0].words);
    if (text === PRINTED_TOO_LONG) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    if (text === null || text.trim() === '') continue;
    if (DOWNLOAD_SUBST_RE.test(text) && on('pipe_to_shell')) return 'pipe_to_shell';
    if (depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    const hit = analyze(text, depth + 1, known, false, rc);
    if (hit) return hit;
  }
  return null;
}

/* ---- printf and echo -e text that a shell runs ----
   `printf '\x72\x6d -rf /etc' | sh` prints a command line and hands it to a shell: the words the rules look for never appear in
   the text as written. A literal `printf FORMAT`, `printf %b ARG` or `echo -e STRING` is decoded (\NNN, \0NNN, \xHH, \u, \U, \n,
   \c) when its output is run: piped (directly or through more pipe stages) into a shell, xargs, an interpreter or a wrapper, or
   inside $( ) or backticks, or part of the script text of sh -c / eval. The decoded text is read like any command line (see
   analyzeText). Only literal strings are read: a word with a variable or a substitution, a format with anything but %s and %b,
   `printf -v`, an echo without -e, or an output over PF_MAX_DECODED gives nothing, and output sent to a file or to cat is not
   read. Not handled: a printf inside a ( ) or { } group that is piped as a whole. */
const PF_MAX_DECODED = 8192;
const PF_MAX_DEPTH = 4;
const PF_MAX_FORMAT_PASSES = 16;
const PF_BUDGET = Symbol('printf-scan-budget');

function pfPush(out, buf) { for (let i = 0; i < buf.length; i++) out.push(buf[i]); }
function pfPushChar(out, ch) { pfPush(out, Buffer.from(ch, 'utf8')); }

/* The bytes a shell prints for the backslash escapes of `s`. `argument` = echo -e and a %b argument (\0NNN, \c stops the output);
   otherwise a printf format and $'...' (\NNN). Returns { bytes, stop }, or null when a \u value is not a character. */
function pfDecodeEscapes(s, argument) {
  const chars = Array.from(s);
  const n = chars.length;
  const out = [];
  let i = 0;
  const digits = (from, max, radix) => {
    let v = 0;
    let k = from;
    while (k < n && k - from < max) {
      if (!/^[0-9a-fA-F]$/.test(chars[k])) break;
      v = v * radix + parseInt(chars[k], radix);
      k++;
    }
    return [v, k];
  };
  while (i < n) {
    const c = chars[i];
    if (c !== '\\') { pfPushChar(out, c); i++; continue; }
    if (i + 1 >= n) { out.push(0x5c); i++; continue; }
    const e = chars[i + 1];
    i += 2;
    switch (e) {
      case '\\': out.push(0x5c); break;
      case 'a': out.push(7); break;
      case 'b': out.push(8); break;
      case 'e': case 'E': out.push(27); break;
      case 'f': out.push(12); break;
      case 'n': out.push(10); break;
      case 'r': out.push(13); break;
      case 't': out.push(9); break;
      case 'v': out.push(11); break;
      case '"': out.push(0x22); break;
      case "'": out.push(0x27); break;
      case '?': out.push(0x3f); break;
      case 'c':
        if (argument) return { bytes: out, stop: true };
        out.push(0x5c, 0x63);
        break;
      case 'x': {
        const [v, k] = digits(i, 2, 16);
        if (k > i) { out.push(v & 0xff); i = k; } else out.push(0x5c, 0x78);
        break;
      }
      case 'u': case 'U': {
        const [v, k] = digits(i, e === 'u' ? 4 : 8, 16);
        if (k > i) {
          if (v > 0x10ffff || (v >= 0xd800 && v <= 0xdfff)) return null;
          pfPushChar(out, String.fromCodePoint(v));
          i = k;
        } else out.push(0x5c, e.charCodeAt(0));
        break;
      }
      case '0': case '1': case '2': case '3': case '4': case '5': case '6': case '7': {
        // \0NNN (echo -e, %b): a zero and up to three more digits. \NNN: up to three digits.
        const start = e === '0' && argument ? i : i - 1;
        let v = 0;
        let k = start;
        while (k < n && k - start < 3 && chars[k] >= '0' && chars[k] <= '7') { v = v * 8 + (chars[k].charCodeAt(0) - 48); k++; }
        out.push(v & 0xff);
        i = k;
        break;
      }
      default:
        out.push(0x5c);
        pfPushChar(out, e);
    }
  }
  return { bytes: out, stop: false };
}

function pfWordName(words) {
  const s = words.findIndex((w) => !ASSIGN_RE.test(w.text));
  return s < 0 ? null : [s, programName(words[s].text)];
}

function pfRunsItsInput(words) {
  const wn = pfWordName(words);
  if (!wn) return false;
  const raw = wn[1];
  const name = raw.replace(/[0-9.]+$/, '');
  return [raw, name].some((x) => SHELLS.has(x) || isWrapperName(x) || x === 'xargs' || x === 'su' || interpreterKind(x) !== '');
}

/* The script word of `sh -c SCRIPT` (also bash -lc) and the words of `eval SCRIPT...`. */
function pfShellScript(words) {
  const wn = pfWordName(words);
  if (!wn) return null;
  const rest = words.slice(wn[0] + 1);
  if (['sh', 'bash', 'zsh', 'dash', 'ksh'].includes(wn[1])) {
    const k = rest.findIndex((w) => w.text.length >= 2 && w.text.startsWith('-') && !w.text.startsWith('--') && /^[A-Za-z]+$/.test(w.text.slice(1)) && w.text.endsWith('c'));
    if (k < 0 || !rest[k + 1]) return null;
    return rest[k + 1].text;
  }
  if (wn[1] === 'eval' && rest.length) return rest.map((w) => w.text).join(' ');
  return null;
}

function pfMatchingParen(chars, from) {
  let depth = 1;
  let quote = '';
  for (let j = from; j < chars.length; j++) {
    const c = chars[j];
    if (quote === "'") { if (c === "'") quote = ''; } else if (quote) {
      if (c === '\\') j++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"') quote = c;
    else if (c === '\\') j++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return chars.length;
}

function pfPrintfOutput(args) {
  let a = args.map((w) => w.text);
  if (a[0] === '--') a = a.slice(1);
  if (!a.length) return null;
  const fmt = a[0];
  // -v var stores the text in a variable instead of printing it
  if (fmt.startsWith('-') && fmt.length > 1) return null;
  const values = a.slice(1);
  let next = 0;
  const out = [];
  const flush = (piece) => {
    if (!piece.length) return true;
    const d = pfDecodeEscapes(piece, false);
    if (d === null) return false;
    pfPush(out, d.bytes);
    return true;
  };
  const fchars = Array.from(fmt);
  for (let pass = 0; pass < PF_MAX_FORMAT_PASSES; pass++) {
    const usedBefore = next;
    let k = 0;
    let piece = '';
    while (k < fchars.length) {
      if (fchars[k] === '%') {
        const conv = fchars[k + 1];
        if (conv === undefined) return null;
        if (conv === '%') piece += '%';
        else if (conv === 'b' || conv === 's') {
          if (!flush(piece)) return null;
          piece = '';
          const v = next < values.length ? values[next] : '';
          next++;
          if (conv === 'b') {
            const d = pfDecodeEscapes(v, true);
            if (d === null) return null;
            pfPush(out, d.bytes);
            if (d.stop) return out;
          } else pfPush(out, Buffer.from(v, 'utf8'));
        } else return null; // width, precision, numbers and the rest: not read
        k += 2;
      } else { piece += fchars[k]; k++; }
    }
    if (!flush(piece)) return null;
    if (next >= values.length || next === usedBefore) break;
  }
  return out;
}

function pfEchoOutput(args) {
  let interpret = false;
  let k = 0;
  while (k < args.length) {
    const t = args[k].text;
    if (t.length >= 2 && t.startsWith('-') && /^[neE]+$/.test(t.slice(1))) {
      for (const c of t.slice(1)) { if (c === 'e') interpret = true; else if (c === 'E') interpret = false; }
      k++;
    } else break;
  }
  if (!interpret) return null;
  const d = pfDecodeEscapes(args.slice(k).map((w) => w.text).join(' '), true);
  return d === null ? null : d.bytes;
}

/* The text a literal printf or echo -e command prints, or null when it is not one or cannot be read safely. */
function pfCommandOutput(words) {
  const wn = pfWordName(words);
  if (!wn || !words[wn[0]].literal) return null;
  const args = words.slice(wn[0] + 1);
  if (args.some((w) => !w.literal)) return null;
  const bytes = wn[1] === 'printf' ? pfPrintfOutput(args) : wn[1] === 'echo' ? pfEchoOutput(args) : null;
  if (!bytes || !bytes.length || bytes.length > PF_MAX_DECODED) return null;
  return Buffer.from(bytes).toString('utf8');
}

/* Cut a command line into simple commands; the substitutions found on the way are scanned at once (their output is run, or
   used as a command word or an argument, by definition). */
function pfParse(line, depth, out, budget) {
  const chars = Array.from(line);
  const n = chars.length;
  budget.used += n;
  if (budget.used > budget.max) throw PF_BUDGET;
  const commands = [];
  let words = [];
  let cur = '';
  let started = false;
  let literal = true;
  let redirected = false;
  let inSingle = false;
  let inDouble = false;
  let i = 0;
  const endWord = () => {
    if (started) words.push({ text: cur, literal });
    cur = '';
    started = false;
    literal = true;
  };
  const endCommand = (pipe) => {
    endWord();
    if (words.length) { commands.push({ words, pipesOn: pipe, redirected }); words = []; }
    else if (pipe) commands.push({ words: [], pipesOn: true, redirected: false }); // an empty stage keeps the pipeline connected
    redirected = false;
  };
  // The line as bash reads it once its substitutions that print a literal safe word are replaced by that word
  // (`$(printf '\x72\x6d') -rf /etc` is `rm -rf /etc`): read again by the caller.
  let inlined = '';
  let skipRaw = false;
  const inlineSubst = (inner, raw) => {
    const cmds = pfScan(inner, true, depth + 1, out, budget);
    const t = cmds && cmds.length === 1 ? pfCommandOutput(cmds[0].words) : null;
    inlined += t !== null && /^[A-Za-z0-9_.\/:=+,@% -]+$/.test(t) ? t : raw;
    skipRaw = true;
  };
  while (i < n) {
    const c = chars[i];
    const next = chars[i + 1];
    const i0 = i;
    skipRaw = false;
    if (inSingle) {
      if (c === "'") inSingle = false; else cur += c;
      i++;
      inlined += c;
      continue;
    }
    if (c === '\\') {
      if (next === '\n') { /* a backslash-newline joins the word */ }
      else if (next !== undefined && inDouble) {
        if (next === '$' || next === '`' || next === '"' || next === '\\') cur += next;
        else cur += '\\' + next;
      } else if (next !== undefined) cur += next;
      else cur += '\\';
      started = true;
      i += 2;
    } else if (c === "'" && !inDouble) { inSingle = true; started = true; i++; }
    else if (c === '"') { inDouble = !inDouble; started = true; i++; }
    else if (c === '$' && next === "'" && !inDouble) {
      // an ANSI-C string: $'\x72\x6d'
      let j = i + 2;
      let raw = '';
      while (j < n && chars[j] !== "'") {
        if (chars[j] === '\\' && j + 1 < n) { raw += chars[j]; j++; }
        raw += chars[j];
        j++;
      }
      const d = pfDecodeEscapes(raw, false);
      if (d !== null) cur += Buffer.from(d.bytes).toString('utf8'); else literal = false;
      started = true;
      i = j + 1;
    } else if (c === '$' && next === '(') {
      const open = i + 2;
      const close = pfMatchingParen(chars, open);
      inlineSubst(chars.slice(open, Math.min(close, n)).join(''), chars.slice(i, Math.min(close + 1, n)).join(''));
      literal = false;
      started = true;
      cur += '$';
      i = close + 1;
    } else if (c === '`') {
      let j = i + 1;
      let inner = '';
      while (j < n && chars[j] !== '`') {
        // inside backticks a backslash only escapes a backtick, a backslash or a dollar sign
        if (chars[j] === '\\' && j + 1 < n && (chars[j + 1] === '`' || chars[j + 1] === '\\' || chars[j + 1] === '$')) j++;
        inner += chars[j];
        j++;
      }
      inlineSubst(inner, chars.slice(i, Math.min(j + 1, n)).join(''));
      literal = false;
      started = true;
      cur += '$';
      i = j + 1;
    } else if (c === '$') {
      // a variable, ${...}, $((...)), $1 ...: what it holds is not known
      if (next !== undefined && (/^[A-Za-z0-9]$/.test(next) || '_{@*#?$!-'.includes(next))) literal = false;
      cur += '$';
      started = true;
      i++;
    } else if (inDouble) { cur += c; started = true; i++; }
    else if (c === ' ' || c === '\t') { endWord(); i++; }
    else if (c === '\n' || c === ';' || c === '(' || c === ')') { endCommand(false); i++; }
    else if (c === '&' && next === '>') { endWord(); i++; } // `&> file`: both outputs go to a file; the > is read next round
    else if (c === '&') { endCommand(false); i += next === '&' ? 2 : 1; }
    else if (c === '|') {
      if (next === '|') { endCommand(false); i += 2; } else { endCommand(true); i += next === '&' ? 2 : 1; }
    } else if (c === '>' || c === '<') {
      // a redirection: the target word is not an argument. 2>, 2>&1 leave standard output alone.
      let fd = null;
      if (started && /^[0-9]*$/.test(cur)) { fd = cur; cur = ''; started = false; literal = true; } else endWord();
      i++;
      const dup = c === '>' && chars[i] === '&';
      const toStdout = c === '>' && !dup && (fd === null || fd === '1');
      while (i < n && '><&|'.includes(chars[i])) i++;
      while (i < n && (chars[i] === ' ' || chars[i] === '\t')) i++;
      while (i < n && !' \t\n;|&()'.includes(chars[i])) {
        if (chars[i] === "'" || chars[i] === '"') {
          const q = chars[i];
          i++;
          while (i < n && chars[i] !== q) i++;
        }
        i++;
      }
      if (toStdout) redirected = true;
    } else { cur += c; started = true; i++; }
    if (!skipRaw) inlined += chars.slice(i0, Math.min(i, n)).join('');
  }
  endCommand(false);
  return { commands, inlined };
}

/* True when the pipeline that starts at command i reaches a command that runs what it reads. */
function pfPipedIntoRunner(commands, i) {
  for (let j = i; commands[j].pipesOn;) {
    j++;
    if (j >= commands.length) return false;
    if (pfRunsItsInput(commands[j].words)) return true;
  }
  return false;
}

function pfScan(line, inSubst, depth, out, budget) {
  if (depth > PF_MAX_DEPTH) return null;
  const { commands, inlined } = pfParse(line, depth, out, budget);
  if (inlined !== line && inlined.trim() !== '' && !out.includes(inlined)) out.push(inlined);
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    // sh -c '<script>': the script text is a line of its own
    const script = pfShellScript(cmd.words);
    if (script !== null) pfScan(script, false, depth + 1, out, budget);
    const text = pfCommandOutput(cmd.words);
    if (text === null) continue;
    const fed = inSubst || (!cmd.redirected && pfPipedIntoRunner(commands, i));
    if (fed && !out.includes(text)) out.push(text);
  }
  return commands;
}

/* The text of every literal printf / echo -e string of the line whose output is run; null when the line is too costly to scan. */
function shellFedTexts(line) {
  if (!line.includes('printf') && !line.includes('echo')) return [];
  const out = [];
  try { pfScan(line, false, 0, out, { used: 0, max: 8 * line.length + 4096 }); } catch (e) { if (e === PF_BUDGET) return null; throw e; }
  return out;
}

/* A download used as the content of a command: echo "$(curl URL)" >> ~/.bashrc, echo "$(curl URL)" | tee -a ~/.zshrc,
   echo "$(curl URL)" | sh, cat <(curl URL) >> ~/.bashrc, Add-Content $PROFILE (iwr URL).Content. Read one command at a time
   (the line is cut at ; && || and line breaks). */
function checkDownloadContent(text) {
  const hasSubst = DOWNLOAD_SUBST_RE.test(text);
  const hasPsWriter = PS_WRITER_RE.test(text) && PS_PROFILE_RE.test(text);
  if (!hasSubst && !hasPsWriter) return null;
  for (const piece of text.split(/;|\r?\n|&&|\|\|/)) {
    if (hasSubst && DOWNLOAD_SUBST_RE.test(piece)) {
      if (on('pipe_to_shell') && PIPE_TO_STDIN_SHELL_RE.test(piece)) return 'pipe_to_shell';
      if (on('rc_download')) {
        for (const re of [RC_REDIRECT_RE, RC_TEE_RE]) {
          re.lastIndex = 0;
          for (let m = re.exec(piece); m !== null; m = re.exec(piece)) if (isRcTarget(m[1])) return 'rc_download';
        }
      }
    }
    if (hasPsWriter && on('rc_download') && PS_WRITER_RE.test(piece) && PS_PROFILE_RE.test(piece) && PS_DL_WORD_RE.test(piece)) return 'rc_download';
  }
  return null;
}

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
    const readings = shellVars.applyVariants(vars, seg.words, seg.sep, seg.opens || 0, seg.dollars || null);
    if (vars.overflow) return OVERFLOW;
    if (seg.sep === '(' && groups.length < MAX_SEGMENTS) groups.push(known);
    const segs1 = readings.map((words) => (words === seg.words ? seg : { ...seg, words }));
    // A brace list in a word is also read the way the shell expands it: each alternative a word of its own ({curl,-o,F,URL}).
    // When there are too many words to list, a command that may run a program these rules read is refused (unless a rule
    // names it first), not read only as written.
    let unlisted = false;
    for (const words of readings) {
      const flat = flatBraceWords(words);
      if (flat === BRACE_OVER) unlisted = unlisted || braceWordsRead(words);
      else if (flat !== null) segs1.push({ ...seg, words: flat });
    }
    for (const s1 of segs1) {
      const hit = checkSimple(s1.words, depth, known, rc);
      if (hit) return hit;
    }
    if (unlisted && (ENABLED === null || ENABLED.size > 0)) return OVERFLOW;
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
      const hitText = pipe.length > 1 ? checkPrintedToShell(pipe, depth, known, rc) : null;
      if (hitText) return hitText;
      const hit2 = checkPipelineReadings(pipe, known, rc);
      if (hit2) return hit2;
      pipe = [];
    }
    // A ( dropped after a pipe (curl URL | (sh)) opens a group of its own: save the folder so its ) pops that entry, not the enclosing one.
    for (let i = 0; i < (seg.opens || 0) && groups.length < MAX_SEGMENTS; i++) groups.push(known);
    if (seg.sep === ')' && groups.length) known = groups.pop();
  }
  return pipe.length ? checkPipelineReadings(pipe, known, rc) : null;
}

/* The line, then each other reading of it (${IFS} as a space, cmd carets removed): a reading only adds blocks. */
function analyze(cmd, depth = 0, known = null, requoted = false, rc = 0) {
  const hit = analyzeText(cmd, depth, known, requoted, rc);
  if (hit || requoted) return hit;
  const text = String(cmd);
  if (text.length > MAX_CHARS) return hit;
  for (const reading of foldedReadings(text)) {
    const h = analyzeText(reading, depth, known, false, rc);
    if (h) return h;
  }
  return hit;
}

function analyzeText(cmd, depth = 0, known = null, requoted = false, rc = 0) {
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
  if ((FORK_BOMB_RE.test(bare)) && on('fork_bomb')) return 'fork_bomb';
  // PowerShell reading: a backtick and a line break continue the line, and so does a next line that starts with a pipe
  // (PowerShell 7), so `iwr URL` + newline + `| iex` is `iwr URL | iex`.
  const psBare = bare.includes('`') || bare.includes('\n')
    ? bare.replace(/`\r?\n/g, ' ').replace(PS_TICK_RE, '').replace(PS_NEXT_PIPE_RE, ' |')
    : bare;
  if ((substDownloadRuns(text, bare) || psDownloadToIex(psBare) || PS_CALL_RE.test(psBare)) && on('pipe_to_shell')) return 'pipe_to_shell';
  const contentHit = checkDownloadContent(text);
  if (contentHit) return contentHit;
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
  // A command substitution as the program of a command ($(echo curl) URL | sh): read again with the program as a placeholder
  // that stands for any program. Like the readings below, this one only adds blocks, for the two download rules.
  if (text.includes('$(')) {
    const folded = foldCommandSubst(text);
    if (folded === null) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    if (folded !== text) {
      const substHit = analyze(folded, depth, known, true, rc);
      if (substHit === 'pipe_to_shell' || substHit === 'rc_download') return substHit;
    }
  }
  // ANSI-C quoting: bash reads $'\x63url' as curl. The words are decoded the way bash does, then read again; as above,
  // this reading only adds a block, and only for the rules that name a program, a file or a path ($'\x73h',
  // $'.bash\x72c', $'\x72m' -rf $'\x7e').
  if (text.includes("$'")) {
    const ansiHit = checkSegments(segmentsOf(policyModule()._decodeAnsiC(text), true), depth, known, rc);
    if (ansiHit === 'pipe_to_shell' || ansiHit === 'rc_download' || ansiHit === 'rm_root_home') return ansiHit;
  }
  // printf / echo -e text that a shell runs (see shellFedTexts): the text it spells is read like a command line of its own.
  if (text.includes('printf') || text.includes('echo')) {
    const fed = shellFedTexts(text);
    if (fed === null) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
    for (const d of fed) {
      if (d.trim() === '') continue;
      if (depth >= MAX_DEPTH) return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
      const fedHit = analyze(d, depth + 1, known, false, rc);
      if (fedHit) return fedHit;
    }
  }
  // Fail closed: never allow a line whose tail was not read.
  return segs.truncated && (ENABLED === null || ENABLED.size > 0) ? OVERFLOW : null;
}

/**
 * Check one shell command (Bash, sh, zsh or PowerShell text).
 * Returns the same shape as evaluate(): { verdict: 'allow' | 'block', confidence, rule, reason, engine, rules_version }.
 */
/* analyze() for one whole command line, with the brace budget fresh; a line that spends it is refused (when any rule is on). */
function analyzeLine(command) {
  BRACE_WORK = 0;
  BRACE_SEEN = new Map();
  BRACE_UNLISTED = false;
  SHELL_SEEN = new Map();
  try {
    const hit = analyze(command, 0);
    if (hit || !BRACE_UNLISTED) return hit;
    return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
  } catch (e) {
    // Any other throw (a bug, a stack overflow, a value that was not expected) means the line was not fully read: it is refused, never allowed.
    return ENABLED === null || ENABLED.size > 0 ? OVERFLOW : null;
  } finally {
    BRACE_SEEN = new Map();
    SHELL_SEEN = new Map();
  }
}

function checkCommand(command) {
  // A command that is not text (null, a Buffer, a number, an array...) was never read, so it is refused, not allowed.
  const hit = typeof command === 'string' ? analyzeLine(command) : NOT_A_STRING;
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
  try { hit = analyzeLine(command); } finally { ENABLED = saved; }
  if (!hit) return null;
  return 'zn blocked this: ' + (REASONS[hit] || OVERFLOW_REASON) + ' (rule: destructive:' + hit + '). ' +
    'Ask the user to confirm before running this command. If they want it, they can run it in their own terminal; do not run it yourself.';
}

/** The rules the agent hooks apply when the user has not changed anything. The other four are opt-in. */
const DEFAULT_RULES = ['rm_root_home', 'disk_overwrite'];

/* Runs fn with the platform name ('win32', 'linux'...) the rules assume, for tests. */
function withPlatform(platform, fn) {
  const saved = PLATFORM;
  PLATFORM = platform;
  try { return fn(); } finally { PLATFORM = saved; }
}

module.exports = { checkCommand, denial, foldIfs, withPlatform, DEFAULT_RULES, COMMAND_RULES_VERSION, RULES: Object.keys(REASONS).map((k) => 'destructive:' + k) };
