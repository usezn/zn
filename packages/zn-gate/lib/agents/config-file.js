'use strict';

/**
 * Small helpers shared by the agent adapters to edit their JSON config
 * files: read (missing file = {}), timestamped backup, atomic write, and
 * removal of only the hook entries zn wrote.
 */

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../broker/files');
const { shQuote, portablePath, windowsCommand, windowsCommandScript } = require('../shell-quote');
const { configParseError } = require('../config-parse');

/**
 * How a JSON file was written, so it can be written back the same way:
 * { eol: '\n' | '\r\n', indent: number of spaces | '\t', bom: boolean, trailingNewline: boolean }.
 * A file that does not exist (or is blank) gets zn's usual format: LF, two spaces, a final newline.
 */
const DEFAULT_STYLE = Object.freeze({ eol: '\n', indent: 2, bom: false, trailingNewline: true });

function detectStyle(text) {
  const bom = text.charCodeAt(0) === 0xFEFF;
  const body = bom ? text.slice(1) : text;
  const style = { ...DEFAULT_STYLE, bom };
  const nl = body.indexOf('\n');
  if (nl < 0) return style; // one line (minified): written out the usual way
  style.eol = body[nl - 1] === '\r' ? '\r\n' : '\n';
  const m = /\n([ \t]+)\S/.exec(body);
  if (m) style.indent = m[1][0] === '\t' ? '\t' : Math.min(m[1].length, 10);
  style.trailingNewline = /\n$/.test(body);
  return style;
}

/** JSON text for data in the given style (default: LF, two spaces, final newline). */
function formatJson(data, style = DEFAULT_STYLE) {
  let out = JSON.stringify(data, null, style.indent);
  if (style.eol !== '\n') out = out.replace(/\n/g, style.eol);
  if (style.trailingNewline) out += style.eol;
  return (style.bom ? '\uFEFF' : '') + out;
}

// The style each parsed object was read in; writeJson and stringifyJson look it up, so callers keep passing plain data.
const STYLES = new WeakMap();

/** Parses JSON text (a leading BOM is allowed) and remembers its style for the data object. Throws SyntaxError. */
function parseJson(text) {
  const style = detectStyle(text);
  const data = JSON.parse(style.bom ? text.slice(1) : text);
  if (data !== null && typeof data === 'object') STYLES.set(data, style);
  return data;
}

/** JSON text for data, in the style it was read in (see parseJson) or the default one. */
function stringifyJson(data) {
  return formatJson(data, STYLES.get(data) || DEFAULT_STYLE);
}

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  if (!text.replace(/^\uFEFF/, '').trim()) return {};
  let data;
  try {
    data = parseJson(text);
  } catch (err) {
    throw new Error(configParseError(file, text, err));
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(file + ' must hold a JSON object, not ' + (data === null ? 'null' : Array.isArray(data) ? 'an array' : typeof data) + ' (left unchanged)');
  }
  return data;
}

/** The "hooks" object of a config file: missing or null is empty; anything else must be an object. */
function hooksOf(data, file) {
  if (data.hooks === undefined || data.hooks === null) return {};
  if (typeof data.hooks !== 'object' || Array.isArray(data.hooks)) {
    throw new Error('"hooks" in ' + file + ' must be an object, not ' + (Array.isArray(data.hooks) ? 'an array' : typeof data.hooks) + ' (left unchanged)');
  }
  return data.hooks;
}

/**
 * Refuses (ZN_USAGE, exit 64) a config file that is a link to nothing: writing it would replace the link with a plain
 * file and the person would lose the link. Nothing is changed. `action` and `agentId` name the command to run again.
 */
function assertNotDangling(file, action, agentId) {
  let broken = false;
  try { broken = fs.lstatSync(file).isSymbolicLink() && !fs.existsSync(file); } catch (_) { broken = false; }
  if (!broken) return;
  const again = action && agentId ? 'run `' + require('../zn-command').znCommand('hooks ' + action + ' ' + agentId) + '` again' : 'run the command again';
  throw require('../errors').znError('ZN_USAGE', file + ' is a link to a file that does not exist, so zn did not change anything. ' +
    'Remove the link or point it to a real file, then ' + again + '.');
}

/**
 * Refuses (plain error, exit 1) a file that exists and is read-only (no write permission bit for anyone): the person
 * made it so on purpose, and zn never changes permissions on a user file. A link is followed to the file it names.
 * Nothing is changed, backed up or written. A file that does not exist passes.
 */
function assertWritable(file) {
  let st;
  try { st = fs.statSync(file); } catch (_) { return; }
  if (!st.isFile() || (st.mode & 0o222) !== 0) return;
  const real = realFile(file);
  throw new Error(file + (real !== file ? ' (the file ' + real + ')' : '') + ' is read-only, so zn did not change anything. ' +
    'Make it writable if you want zn to edit it, then run the command again.');
}

/**
 * Refuses (plain error, exit 1) a config file whose folder zn cannot write to: the atomic write needs a new file there.
 * Checked at the start of an install, before a backup, a launcher or a state file is written, so a failed install
 * leaves nothing behind. A folder that does not exist yet is judged by the nearest folder above it that does.
 */
function assertDirWritable(file) {
  let dir = path.dirname(realFile(file));
  for (;;) {
    let st = null;
    try { st = fs.statSync(dir); } catch (_) { /* not there yet */ }
    if (st) {
      if (!st.isDirectory()) return; // the write will report it
      try { fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK); return; } catch (_) { /* below */ }
      throw new Error(dir + ' is read-only, so zn did not change anything. Make it writable if you want zn to edit ' + file + ', then run the command again.');
    }
    const up = path.dirname(dir);
    if (up === dir) return;
    dir = up;
  }
}

/** Removes a backup this run made when a later step fails; a file that existed before the run is never touched. */
function dropBackup(backupFile) {
  if (!backupFile) return;
  try { fs.unlinkSync(backupFile); } catch (_) { /* none */ }
}

/** Both checks, for an install, which always writes: a link to nothing, then a read-only file. */
function assertEditable(file, action, agentId) {
  assertNotDangling(file, action, agentId);
  assertWritable(file);
  assertDirWritable(file);
}

function backup(file) {
  assertWritable(file);
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  const dest = file + '.bak-zn-' + stamp;
  fs.copyFileSync(file, dest);
  return dest;
}

/** Where the config really lives: an existing symlink is followed, so the link itself stays as it is. */
function realFile(file) {
  try { return fs.realpathSync(file); } catch (_) { return file; }
}

/**
 * Project scope only: refuses (code ZN_USAGE) a config path a repository could point elsewhere, before anything is
 * read, backed up or written. A link, a hard-linked file, a linked folder on the path, or a path that leaves the
 * project is refused (see lib/project-file.js). User scope is left as it is.
 */
function assertProjectPath(file, opts = {}, action, agentId) {
  if ((opts.scope || 'user') !== 'project') return;
  const what = action && agentId ? require('../zn-command').znCommand('hooks ' + action + ' ' + agentId + ' --project', { env: opts.env }) : null;
  require('../project-file').assertProjectFile(file, path.resolve(opts.projectDir || process.cwd()), what);
}

function writeJson(file, data) {
  assertWritable(file);
  const target = realFile(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o644;
  writeFileAtomic(target, stringifyJson(data), mode);
}

/**
 * User scope: writes `text` to the file a config path really is. A symlink (a dotfiles setup) is followed, so the link
 * stays and its target gets the change; the write is atomic in the target's folder. When the target lies outside the
 * home folder, one line naming it goes to report.warnings. Project scope writes the path itself (it is already known
 * to be a plain file inside the project). A dangling link resolves to itself, as before.
 */
function writeLinked(file, text, mode, opts, report) {
  assertWritable(file);
  const project = ((opts && opts.scope) || 'user') === 'project';
  const target = project ? file : realFile(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // The file keeps the permissions it has; `mode` is only for a file that does not exist yet.
  try { mode = fs.statSync(target).mode & 0o777; } catch (_) { /* new file */ }
  writeFileAtomic(target, text, mode);
  if (!project && target !== file && report && Array.isArray(report.warnings)) {
    const home = (opts && opts.home) || require('os').homedir();
    let h = home;
    try { h = fs.realpathSync(home); } catch (_) { /* keep as is */ }
    const rel = path.relative(h, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) report.warnings.push('wrote ' + target + ' (linked from ' + file + ')');
  }
  return target;
}

/** A path as one sh word (single quotes; see lib/shell-quote.js). */
function quoteArg(s, platform = process.platform) {
  return shQuote(portablePath(s, platform));
}

function runnerPath() {
  return path.resolve(__dirname, '..', 'hooks', 'runner.js');
}

/**
 * The command an agent runs for each hook event. A user install names this
 * user's node and runner. A project install is shared through the repository,
 * so it names `zn` on PATH instead of any path of this user.
 */
function hookCommand(agentId, opts = {}) {
  if (opts.command) return opts.command;
  if ((opts.scope || 'user') === 'project') return 'zn hook ' + agentId;
  const platform = opts.platform || process.platform;
  return quoteArg(opts.nodePath || process.execPath, platform) + ' ' + quoteArg(opts.runnerPath || runnerPath(), platform) + ' ' + agentId;
}

/**
 * The same command for a Windows shell that may be cmd.exe or PowerShell:
 * Codex runs `commandWindows` through %COMSPEC% /C (cmd.exe), and Cursor wraps
 * hook commands in PowerShell. It calls powershell.exe with PowerShell-quoted
 * paths, written so that neither cmd.exe nor an outer PowerShell or Git Bash
 * expands anything in them (see windowsCommand in lib/shell-quote.js).
 */
function hookCommandWindows(agentId, opts = {}) {
  if ((opts.scope || 'user') === 'project') return 'zn hook ' + agentId;
  return windowsCommand(opts.nodePath || process.execPath, [opts.runnerPath || runnerPath()], [agentId], { encoded: opts.encodedCommand === true });
}

/**
 * Whether a hook command is one zn wrote for this agent: `zn hook <agent>`,
 * the runner called with double quotes (older versions) or single quotes,
 * or the Windows powershell.exe form.
 */
function isOurs(command, agentId) {
  if (typeof command !== 'string') return false;
  // zn's launcher script (lib/agents/launcher.js): '<dir>/zn-hook-<agent>.sh' <Event>
  if (new RegExp("zn-hook-" + agentId + "\\.sh'? [A-Za-z]+\\s*$").test(command)) return true;
  // The project hook with its own start guard (lib/agents/launcher.js projectShCommand).
  if (require('./launcher').isProjectGuard(command, agentId)) return true;
  const re = new RegExp('(\\bhook ' + agentId + '|hooks[\\\\/]runner\\.js["\']? ' + agentId + ')\\s*$');
  if (re.test(command)) return true;
  const script = windowsCommandScript(command);
  return script !== null && re.test(script);
}

module.exports = { assertNotDangling, assertWritable, assertDirWritable, dropBackup, assertEditable, readJson, parseJson, stringifyJson, formatJson, detectStyle, hooksOf, backup, writeJson, writeLinked, assertProjectPath, quoteArg, runnerPath, hookCommand, hookCommandWindows, isOurs };
