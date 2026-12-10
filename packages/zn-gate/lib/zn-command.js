'use strict';
/**
 * The command a person should type to run zn.
 *
 * Users who only installed the plugin may not have `zn` on PATH, so the
 * suggestion falls back to `npx -y zn-gate@<version>`. Every bin of the
 * package points to bin/cli.js, so both forms run the same program.
 *
 * On Windows the suggestions for `zn` use the `.cmd` shim (`zn.cmd`): with the
 * default Restricted execution policy PowerShell refuses to run the `.ps1` shim
 * that npm also writes. The npx command is always printed as `npx`, the word
 * people type and the one the docs use; code that starts npx itself may still
 * run `npx.cmd`.
 */

const path = require('path');
const exe = require('./exe');
const { version } = require('../package.json');

// Only absolute directories count: a relative PATH entry (".", "") would find
// a zn in whatever folder the person happens to be in.
//
// A tool launched through `npx -y zn-gate ...` (or pnpm dlx, bunx) gets the bin folder of its temporary
// install put in front of PATH, so `zn` resolves while it runs, but the person's own shell has no `zn`.
// Those folders do not count, nor do the node_modules/.bin folders npm adds for `npm exec`.
const TEMP_RUNNER_DIR = /[\\/](?:_npx|dlx-[^\\/]*|bunx-[^\\/]*)[\\/]/;
const NPM_BIN_DIR = /[\\/]node_modules[\\/]\.bin[\\/]?$/;

function absoluteDirs(pathValue, env) {
  const viaExec = !!env && (env.npm_command === 'exec' || env.npm_command === 'dlx');
  return String(pathValue || '').split(path.delimiter)
    .filter((d) => d && path.isAbsolute(d) && !TEMP_RUNNER_DIR.test(d + '/') && !(viaExec && NPM_BIN_DIR.test(d)))
    .join(path.delimiter);
}

function onPath(env) {
  const dirs = absoluteDirs(env.PATH || env.Path || '', env);
  return exe.resolveExecutable('zn', { PATH: dirs, PATHEXT: env.PATHEXT }) !== null;
}

// The PATH lookup is done once per process for the real environment.
let cachedOnPath = null;

function znOnPath(env) {
  if (env) return onPath(env);
  if (cachedOnPath === null) cachedOnPath = onPath(process.env);
  return cachedOnPath;
}

/** The program name to type: `cliName('zn')` is `zn.cmd` on Windows, `zn` elsewhere; `npx` is `npx` everywhere. */
function cliName(name, platform = process.platform) {
  return platform === 'win32' && name !== 'npx' ? name + '.cmd' : name;
}

/** `znCommand('env shadow .env')` -> `zn env shadow .env` or the npx form. */
function znCommand(args, opts = {}) {
  const platform = opts.platform || process.platform;
  const tail = String(args || '').trim();
  if (znOnPath(opts.env)) return tail ? cliName('zn', platform) + ' ' + tail : cliName('zn', platform);
  const npx = cliName('npx', platform) + ' -y zn-gate@' + version;
  return tail ? npx + ' ' + tail : npx;
}

// The zn subcommands that messages tell a person to type after `zn` or `zn-gate`.
const CLI_VERBS = 'hooks|env|secret|unlock|lock|run|hook|init|check|audit|test|status|stats|scan|evidence|vault|connect|disconnect|uninstall|team|pins|secrets-mcp|why';
// `npx -y zn-gate` is never rewritten, so the package name after `-y` is skipped here.
const ZN_WORD = new RegExp('(^|[^\\w./-])(?<!-y )(zn-gate|zn)(?= (?:' + CLI_VERBS + ')\\b)', 'g');

const CODE_SPAN = /`[^`\n]+`/g;

/** A command line (a `manual:` step): every zn command in it is rewritten for Windows; npx stays `npx`. */
function winManualText(text, platform = process.platform) {
  if (platform !== 'win32' || typeof text !== 'string') return text;
  return text.replace(ZN_WORD, (m, pre, name) => pre + name + '.cmd');
}

/**
 * A message that names zn commands, written for the shell the person uses.
 * Only the text between backticks (inline code) changes, so ordinary sentences
 * stay as they are: on Windows `zn hooks install x` becomes `zn.cmd hooks install x`
 * while `npx -y zn-gate init` stays as it is, and a sentence
 * that says "no zn check runs" is left alone. Other systems get the text back unchanged.
 */
function winCommandText(text, platform = process.platform) {
  if (platform !== 'win32' || typeof text !== 'string') return text;
  return text.replace(CODE_SPAN, (span) => winManualText(span, platform));
}

module.exports = { znCommand, znOnPath, cliName, winCommandText, winManualText, PACKAGE_VERSION: version };
