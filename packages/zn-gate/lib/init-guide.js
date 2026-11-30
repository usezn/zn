'use strict';

/**
 * zn-gate init: the guided setup. It finds the coding agents on this machine,
 * checks which ones zn already protects (lib/check.js), and for each one that
 * is not protected shows the one route that protects it:
 *   - Claude Code: the zn-gate plugin (two `claude plugin` commands, or the
 *     same two `/plugin` commands typed in Claude Code when there is no
 *     `claude` command);
 *   - Codex CLI, Cursor, OpenCode: `zn hooks install <agent>`, from a global
 *     install of zn-gate (hooks never point into the npx cache or another
 *     temporary copy, which can be deleted).
 * In your own terminal it offers to run each step, one confirmation each.
 * Without a terminal, or when an AI agent runs it, it only prints the steps,
 * and the agent hooks deny `zn-gate init` to agents (lib/hooks/policy.js), as
 * they deny `zn hooks install`. It ends with `zn-gate check`.
 *
 * Programs are run by absolute path, found only in absolute PATH entries, so
 * a program planted in the current folder (a cloned repository) never runs.
 *
 * The previous behaviour of `init` (wrapping the MCP servers you already use
 * with the zn-gate proxy) is `zn-gate init --wrap-mcp`.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PKG_ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;
// The marketplace is added at the plugin tag plugin-v<version>, not at the release tag v<version> and not untagged.
// The plugin pin (plugins/zn-gate: package.json, package-lock.json and scripts/zn-gate.lock.json, with the npm integrity and
// the digest of every file, which the launcher checks on each call) is committed after npm publishes a release, so the
// release tag vX.Y.Z still holds the pin of the PREVIOUS release, and the default branch can move after this zn-gate was
// published. Once the pin commit is merged into main, the protected tag plugin-vX.Y.Z is created on it and never moves:
// the marketplace, the plugin's hooks.json and its launcher scripts all come from an immutable ref whose lock pins this
// release. This zn-gate's version is the one the plugin pins once this release is pinned.
const MARKETPLACE_REF = 'usezn/zn#plugin-v' + VERSION;
const isWin = process.platform === 'win32';

/* zn-gate runs from a temporary copy (npx, pnpm dlx, yarn dlx, bunx) rather than an install that stays. */
function fromTemporaryCopy(dir = __dirname) {
  return /[\\/](?:_npx|dlx(?:-[^\\/]*)?|xfs-[^\\/]*|\.bun[\\/]install[\\/]cache|bunx-[^\\/]*)[\\/]/.test(dir);
}

/* Absolute path of a program, searched only in absolute PATH entries (exe.programEnv, exe.findProgram); null when not
 * found. On Windows an npm-installed .cmd (npm, claude, zn) comes first, then an .exe. */
function findProgram(name, env) {
  const exe = require('./exe');
  const e = env || process.env;
  if (isWin) {
    const cmd = exe.whichSync(name + '.cmd', exe.programEnv(e).PATH);
    if (cmd) return path.resolve(cmd);
  }
  return exe.findProgram(name, e);
}

function samePath(a, b) {
  const norm = (p) => { let r = path.resolve(p); try { r = fs.realpathSync(r); } catch (err) { /* keep it */ } return isWin ? r.toLowerCase() : r; };
  return norm(a) === norm(b);
}

function cmp(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  // 1.9.0-rc.1 comes before 1.9.0.
  const preA = /-/.test(String(a));
  const preB = /-/.test(String(b));
  return preA === preB ? 0 : (preA ? -1 : 1);
}

/* Run a program found by findProgram, with fixed arguments. */
/* Without internet, npm retries for minutes before it gives up. These flags make it fail within about 30 s, and the child
   process is stopped after 3 minutes whatever npm does. */
const NPM_NETWORK_FLAGS = ['--fetch-retries=1', '--fetch-retry-mintimeout=1000', '--fetch-retry-maxtimeout=5000', '--fetch-timeout=15000'];
const NPM_INSTALL_TIMEOUT_MS = 180000;

/* On Windows npm.cmd only starts npm-cli.js with the node next to it, through cmd.exe. A timeout ends cmd.exe but not
   that node, which goes on installing and writing after zn has moved on. [node, npm-cli.js] to run npm directly, without
   a shell, so a timeout ends npm itself; null when `file` is not npm.cmd in the layout Node.js installs. */
function npmCli(file, platform = process.platform) {
  if (platform !== 'win32' || !/^npm\.cmd$/i.test(path.basename(file))) return null;
  const dir = path.dirname(file);
  const cli = path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!fs.existsSync(cli)) return null;
  const node = path.join(dir, 'node.exe');
  return [fs.existsSync(node) ? node : process.execPath, cli];
}

function spawnProgram(file, args, env, extra = {}) {
  // The program gets only the absolute PATH entries: a .cmd shim (npm, claude on Windows) looks up `node` by name, and
  // so do the programs it starts; a relative entry would point into the folder zn runs in, often a project.
  const childEnv = require('./exe').programEnv(env || process.env);
  const direct = isWin ? npmCli(file) : null;
  if (direct) return spawnSync(direct[0], [direct[1], ...args], { ...extra, env: childEnv, windowsHide: true });
  // A .cmd file (npm, claude, zn on Windows) only starts through cmd.exe; its path is absolute and quoted.
  if (isWin && /\.cmd$/i.test(file)) {
    return spawnSync('"' + file + '"', args, { ...extra, env: childEnv, shell: true, windowsHide: true });
  }
  return spawnSync(file, args, { ...extra, env: childEnv, windowsHide: true });
}

/* {npm, prefix, pkgDir, version, zn} of the global npm install of zn-gate, or {} when npm is not found. */
function globalInstall(env) {
  const npm = findProgram('npm', env);
  if (!npm) return {};
  const r = spawnProgram(npm, ['prefix', '-g'], env, { encoding: 'utf8', timeout: 30000 });
  const prefix = r.status === 0 ? String(r.stdout || '').trim() : '';
  if (!prefix || !path.isAbsolute(prefix)) return { npm };
  const pkgDir = isWin ? path.join(prefix, 'node_modules', 'zn-gate') : path.join(prefix, 'lib', 'node_modules', 'zn-gate');
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version || null; } catch (err) { version = null; }
  const zn = isWin ? path.join(prefix, 'zn.cmd') : path.join(prefix, 'bin', 'zn');
  return { npm, prefix, pkgDir, version, zn };
}

/* The plan: {items: [{id, name, found, state, problem, steps}], setup: [step]} ; a step is {label, run: [file, args] | null, manual}. */
async function plan(opts = {}) {
  const { getAdapter } = require('./agents');
  const { check, _internal: { pluginNodeStatus, PLUGIN_NODE_MIN, PLUGIN_UPDATE_NOTE: pluginUpdateNote } } = require('./check');
  const env = opts.env || process.env;
  const home = opts.home;
  const nodeVersion = opts.nodeVersion || process.versions.node;
  const nodeSt = pluginNodeStatus({ env, nodeVersion: opts.nodeVersion, hookNode: opts.hookNode });
  const res = await check({ home, env, cwd: opts.cwd, nodeVersion, pluginNode: nodeSt, hookTimeoutMs: opts.hookTimeoutMs });
  let temporary = opts.temporary !== undefined ? opts.temporary : fromTemporaryCopy();
  const glob = opts.global || globalInstall(env);
  if (opts.temporary === undefined && !temporary && glob.pkgDir && !samePath(PKG_ROOT, glob.pkgDir)) temporary = true;
  // Without npm, an install inside node_modules (a project dependency) is not used for hooks either.
  if (opts.temporary === undefined && !temporary && !glob.pkgDir && /[\\/]node_modules[\\/]/.test(PKG_ROOT + path.sep)) temporary = true;
  const items = [];
  let needsZn = false;
  for (const r of res.results) {
    const found = r.state !== 'not-set-up' || getAdapter(r.id).detect({ home, env });
    const item = { id: r.id, name: r.name, found, state: r.state, problem: r.problem || '', steps: [], update: r.pluginOutdated ? pluginUpdateNote(r.pluginOutdated.installed) : '' };
    if (found && r.state !== 'protected') {
      // Claude Code set up with zn's own hooks is repaired with them, and with the plugin as well it drops them:
      // installing the plugin on top would run both sets.
      // A broken plugin next to zn's own hooks that do not work either: the hooks are repaired first (below).
      let hooksVerb = r.id !== 'claude-code' ? 'install' : r.via === 'hooks' ? 'install'
        : r.via === 'both' && r.duplicate ? 'uninstall' : r.via === 'both' && r.pluginBroken && r.hooksBroken ? 'install' : null;
      // The plugin needs Node.js 20.19 or later: with an older one it is not installed, and zn's own hooks are set up instead.
      // A plugin that is already installed does not work there either: once the hooks are seen to work, it is turned off.
      let dropPlugin = false;
      if (r.id === 'claude-code' && !nodeSt.ok && !hooksVerb && !r.rulesFault && (r.via === 'plugin' || r.state === 'not-set-up')) {
        hooksVerb = 'install';
        dropPlugin = r.via === 'plugin' && !r.pluginOff;
        const need = nodeSt.unknown ? 'zn-gate could not find or run the `node` that the hooks of the plugin start with (the first one on your PATH), and the plugin needs Node.js ' + PLUGIN_NODE_MIN + ' or later'
          : 'it needs Node.js ' + PLUGIN_NODE_MIN + ' or later (' + nodeSt.why + ')';
        item.note = dropPlugin
          ? 'Claude Code plugin will be turned off: ' + need + '; zn\'s hooks will be used instead. To use the plugin, install Node.js 22 LTS from nodejs.org, then open a new terminal.'
          : 'Claude Code plugin skipped: ' + need + '. zn\'s hooks are set up instead, and they protect Claude Code on this Node.js. To use the plugin, install Node.js 22 LTS from nodejs.org, then open a new terminal.';
      }
      const disablePlugin = () => {
        const claude = opts.claude !== undefined ? opts.claude : findProgram('claude', env);
        if (claude) return { label: 'turn off the zn-gate plugin (zn\'s own hooks stay)', run: [claude, ['plugin', 'disable', 'zn-gate@usezn']], manual: 'claude plugin disable zn-gate@usezn' };
        return { label: 'do this yourself', run: null, manual: 'in Claude Code, type /plugin disable zn-gate@usezn' };
      };
      if (r.rulesFault) {
        // zn's own rules let the test .env through: zn-gate itself needs repair, whatever runs the hooks.
        item.steps.push({ label: 'first do this yourself', run: null, manual: r.fix });
      } else if (!hooksVerb && r.pluginBroken) {
        // The plugin does not work next to zn's own hooks, which check found working: turn the plugin off and keep the hooks.
        item.steps.push(disablePlugin());
      } else if (!hooksVerb && r.via === 'both') {
        // Something other than the plugin (a Claude Code setting that stops all hooks, zn's rules): neither set is touched.
        item.steps.push({ label: 'first do this yourself', run: null, manual: r.fix });
      } else if (!hooksVerb && r.needsGitBash) {
        // The plugin is installed but Claude Code has no Git Bash to start its hook with (Windows): installing the plugin again
        // cannot give it one. Git for Windows (or CLAUDE_CODE_GIT_BASH_PATH) comes first, or zn's own hooks instead; the fix says both.
        item.steps.push({ label: 'first do this yourself', run: null, manual: r.fix });
      } else if (!hooksVerb && r.pluginOff) {
        // Installed but turned off: installing it again would not turn it on.
        const claude = opts.claude !== undefined ? opts.claude : findProgram('claude', env);
        if (claude) item.steps.push({ label: 'turn on the zn-gate plugin', run: [claude, ['plugin', 'enable', 'zn-gate@usezn']], manual: 'claude plugin enable zn-gate@usezn' });
        else item.steps.push({ label: 'do this yourself', run: null, manual: 'in Claude Code, type /plugin enable zn-gate@usezn' });
      } else if (!hooksVerb) {
        const claude = opts.claude !== undefined ? opts.claude : findProgram('claude', env);
        if (claude) {
          if (staleMarketplace(home, env)) item.steps.push({ label: 'remove the usezn marketplace that points at another plugin tag', run: [claude, ['plugin', 'marketplace', 'remove', 'usezn']], manual: 'claude plugin marketplace remove usezn' });
          item.steps.push({ label: 'add the usezn plugin marketplace', run: [claude, ['plugin', 'marketplace', 'add', MARKETPLACE_REF]], manual: 'claude plugin marketplace add ' + MARKETPLACE_REF });
          item.steps.push({ label: 'install the zn-gate plugin', run: [claude, ['plugin', 'install', 'zn-gate@usezn']], manual: 'claude plugin install zn-gate@usezn' });
        } else {
          item.steps.push({ label: 'do this yourself', run: null, manual: 'in Claude Code, type /plugin marketplace add ' + MARKETPLACE_REF + ' and then /plugin install zn-gate@usezn' });
        }
      } else {
        needsZn = true;
        // This install's own CLI, or, from a temporary copy, the global one (by absolute path).
        const zn = temporary ? (glob.zn || null) : process.execPath;
        const args = temporary ? ['hooks', hooksVerb, r.id] : [path.join(PKG_ROOT, 'bin', 'cli.js'), 'hooks', hooksVerb, r.id];
        const label = hooksVerb === 'uninstall' ? 'remove zn\'s own hooks for ' + r.name + ' (the zn-gate plugin stays)' : 'install zn\'s hooks for ' + r.name;
        item.steps.push({ label, run: zn ? [zn, args] : null, manual: 'zn hooks ' + hooksVerb + ' ' + r.id, needsGlobal: temporary });
        // Only after the hooks are repaired and seen to work: the steps stop at the first one that is skipped or fails,
        // so the plugin is never turned off while the hooks still do not work.
        if (r.pluginBroken || dropPlugin) {
          item.steps.push({ label: 'check that zn\'s hooks for ' + r.name + ' work now', manual: 'zn-gate check (go on only if it says the hooks work)', verify: () => hooksWorkNextToPlugin({ ...opts, nodeVersion, pluginNode: nodeSt }, r.id) });
          const off = disablePlugin();
          if (dropPlugin) off.done = 'Claude Code plugin turned off; zn\'s hooks protect Claude Code. Update Node.js to use the plugin.';
          item.steps.push(off);
        }
      }
    }
    items.push(item);
  }
  const setup = [];
  if (needsZn && temporary) {
    if (glob.version && cmp(glob.version, VERSION) >= 0) {
      // A global install that is the same or newer is used as it is: never downgrade it.
    } else if (glob.npm) {
      setup.push({ label: 'install zn-gate ' + VERSION + ' for your user' + (glob.version ? ' (you have ' + glob.version + ')' : ''), run: [glob.npm, ['install', '-g', ...NPM_NETWORK_FLAGS, 'zn-gate@' + VERSION]], timeout: NPM_INSTALL_TIMEOUT_MS, manual: 'npm install -g zn-gate@' + VERSION, shown: 'npm install -g ' + NPM_NETWORK_FLAGS.join(' ') + ' zn-gate@' + VERSION });
    } else {
      setup.push({ label: 'install zn-gate for your user', run: null, manual: 'npm install -g zn-gate' });
    }
  }
  return { items, setup, temporary };
}

/* After the hooks are repaired next to a broken plugin: '' when check now finds those hooks working, else why not. */
async function hooksWorkNextToPlugin(opts, id) {
  const { check } = require('./check');
  const r = (await check({ home: opts.home, env: opts.env || process.env, cwd: opts.cwd, nodeVersion: opts.nodeVersion, hookNode: opts.hookNode, pluginNode: opts.pluginNode })).results.find((x) => x.id === id);
  if (!r) return 'zn-gate check did not report it';
  if (r.state === 'protected' || (r.pluginBroken && !r.hooksBroken)) return '';
  return r.problem || 'zn-gate check did not find them working';
}

/* Run one step in the user's terminal (inherits stdio). Absolute program path and fixed arguments only. */
function runStep(step, env) {
  const [file, args] = step.run;
  // stderr is copied to the terminal as it is, and kept to tell a permission failure from any other.
  const extra = { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8' };
  if (step.timeout) extra.timeout = step.timeout;
  const r = spawnProgram(file, args, env, extra);
  if (r.stderr) process.stderr.write(r.stderr);
  return { ok: !r.error && r.status === 0, stderr: String(r.stderr || ''), timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT') };
}

const isPosix = process.platform !== 'win32';

/* The folder `npm install -g` writes to, when known. */
function globalPrefix(opts, step) {
  if (opts.prefix) return opts.prefix;
  if (opts.global && opts.global.prefix) return opts.global.prefix;
  try { return globalInstall(opts.env || process.env).prefix || ''; } catch { return ''; }
}

/* True when npm's output shows it could not reach the registry (no internet, DNS or proxy failure), or it was stopped for waiting too long. */
function networkFailure(stderr, timedOut) {
  return Boolean(timedOut) || /\b(EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ENETUNREACH)\b/.test(String(stderr || ''));
}

function networkAdvice(manual) {
  return [
    '  that did not finish. npm could not reach the registry.',
    '  The cause may be no internet connection, a VPN or proxy that blocks it, or a company registry that is down.',
    '  Check your connection (and your VPN or proxy), then run it again:',
    '    ' + manual,
    ''
  ].join(String.fromCharCode(10)) + String.fromCharCode(10);
}

/* The install ran past its time limit and was stopped: the network may only be slow, and the install may be half done. */
function timeoutAdvice(manual, ms) {
  return [
    '  that was stopped: the install took longer than ' + Math.round((ms || NPM_INSTALL_TIMEOUT_MS) / 1000) + ' seconds.',
    '  Your connection may just be slow. The install may be incomplete, so check what is there with:',
    '    npm ls -g zn-gate',
    '  Then run it again:',
    '    ' + manual,
    ''
  ].join(String.fromCharCode(10)) + String.fromCharCode(10);
}

/* True when npm could not write its global folder: EACCES/EPERM in its output, or that folder is not writable. POSIX only. */
function permissionFailure(stderr, prefix) {
  if (!isPosix) return false;
  if (/\b(EACCES|EPERM)\b|permission denied/i.test(String(stderr || ''))) return true;
  if (!prefix) return false;
  try { fs.accessSync(prefix, fs.constants.W_OK); return false; } catch (e) { return e.code === 'EACCES' || e.code === 'EPERM'; }
}

/* The next step after a permission failure: never sudo; same commands as https://usezn.com/docs/install. */
function permissionAdvice({ prefix, env, todo, shell }) {
  const sh = shell || String((env && env.SHELL) || '');
  const profile = /zsh/.test(sh) || process.platform === 'darwin' ? '~/.zshrc' : '~/.bashrc';
  const left = (todo || []).filter((i) => i.steps.some((x) => x.needsGlobal)).map((i) => i.name);
  const lines = [
    '  that did not finish: npm is not allowed to write to its global folder' + (prefix ? ' (' + prefix + ')' : '') + '.',
    left.length
      ? '  Until zn-gate is installed for your user, ' + left.join(', ') + ' stay' + (left.length === 1 ? 's' : '') + ' unprotected.'
      : '  Until zn-gate is installed for your user, the agents above that need it stay unprotected.',
    '  Fix it without administrator rights, in your own terminal:',
    '    mkdir -p ~/.npm-global && npm config set prefix ~/.npm-global',
    '    echo \'export PATH="$HOME/.npm-global/bin:$PATH"\' >> ' + profile,
    '  Then open a new terminal and run: ' + require('./zn-command').cliName('npx') + ' -y zn-gate init',
    '  Or install Node.js with a version manager such as nvm (https://github.com/nvm-sh/nvm), which needs no special permissions.',
    '  More: https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally',
    ''
  ];
  return lines.join(String.fromCharCode(10)) + String.fromCharCode(10);
}

/* True when Claude Code already has the usezn marketplace from another source (an older plugin tag): adding it again then
   fails with "source does not match". Reads Claude Code's own list; never throws. */
function staleMarketplace(home, env) {
  const dir = (env && env.CLAUDE_CONFIG_DIR) || (home ? path.join(home, '.claude') : null);
  if (!dir) return false;
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'plugins', 'known_marketplaces.json'), 'utf8'));
    const entry = data && data.usezn;
    if (!entry || typeof entry !== 'object') return false;
    return !JSON.stringify(entry.source !== undefined ? entry.source : entry).includes(MARKETPLACE_REF.split('#')[1]);
  } catch (err) {
    return false;
  }
}

function marketplaceMismatchAdvice(manual) {
  return '  the usezn marketplace is already added from another source (an older plugin tag). Run these in your own terminal: '
    + 'claude plugin marketplace remove usezn; ' + manual + '; claude plugin install zn-gate@usezn\n';
}

/**
 * guide({home, env, cwd, stdin, write, confirm, run}) -> exit code.
 * `confirm(question)` resolves true/false; it is asked only when a person runs init in a terminal.
 */
async function guide(opts = {}) {
  const env = opts.env || process.env;
  const { winCommandText, winManualText } = require('./zn-command');
  const out = opts.write || ((s) => process.stdout.write(s));
  const w = (s) => out(winCommandText(s));
  const tty = require('./broker/tty');
  const stdin = opts.stdin || process.stdin;
  const agent = tty.agentDetected(env, opts);
  const interactive = Boolean(stdin.isTTY) && !agent;
  const { items, setup } = await plan(opts);
  // A step's manual text is a command line: on Windows it names the .cmd forms.
  for (const st of [...setup, ...items.flatMap((i) => i.steps)]) if (st.manual) st.manual = winManualText(st.manual);

  w('\nzn-gate init: set up zn for the coding agents on this machine\n\n');
  const todo = items.filter((i) => i.steps.length);
  for (const i of items) {
    if (!i.found) w(`  -  ${i.name.padEnd(12)} not found on this machine\n`);
    else if (i.state === 'protected') w(`  OK ${i.name.padEnd(12)} already protected by zn\n`);
    else w(`  >  ${i.name.padEnd(12)} ${i.state === 'not-protected' ? 'not protected: ' + i.problem : 'not set up yet'}\n`);
  }
  for (const i of items) if (i.note && i.steps.length) w(`${i.note}\n`);
  // A plugin older than this zn-gate is not moved by init (the marketplace is added at a plugin tag): say how to move it.
  for (const i of items) if (i.update) w(`  (${i.name}: ${i.update})\n`);
  w('\n');
  const tail = () => w('(To wrap the MCP servers in your agent configs, which `zn-gate init` used to do: `zn-gate init --wrap-mcp`.)\n');
  if (!items.some((i) => i.found)) {
    w('No supported coding agent was found (Claude Code, Codex CLI, Cursor, OpenCode, Antigravity, ZCode desktop app). Nothing was changed.\n');
    w('Install one, then run `npx -y zn-gate init` again. Other editors: https://usezn.com/docs/install\n');
    tail();
    return 1;
  }
  if (!todo.length) {
    w('Every agent found is already protected. To see it block a test secret: `zn-gate check`\n');
    return 0;
  }
  const allSteps = [...setup, ...todo.flatMap((i) => i.steps)];
  if (!interactive) {
    w((agent
      ? 'An AI agent is running this, so zn only prints the steps: installing hooks is your decision.'
      : 'This is not an interactive terminal, so zn only prints the steps.') + ' Nothing was changed.\n');
    w('Run them in your own terminal:\n\n');
    for (const s of allSteps) w(`  ${s.manual}\n`);
    w('\nThen check that it works: `npx -y zn-gate check`\n');
    tail();
    return 1;
  }
  const ask = opts.confirm || ((q) => tty.confirm(q, { stdin, stderr: process.stderr }));
  const run = opts.run || runStep;
  let skipped = 0;
  let globalReady = !setup.length;
  for (const s of setup) {
    if (!s.run) { w(`First, ${s.label}: ${s.manual}\n`); skipped++; break; }
    if (!(await ask(`${s.label}: run \`${s.shown || s.manual}\`?`))) { w(`  skipped. You can run it later: ${s.manual}\n`); skipped++; break; }
    const res = run(s, env);
    if (!(res === true || (res && res.ok))) {
      if (s.run && res && res.timedOut) w(timeoutAdvice(s.manual, s.timeout));
      else if (s.run && networkFailure(res && res.stderr, false)) w(networkAdvice(s.manual));
      else if (s.run && permissionFailure(res && res.stderr, globalPrefix(opts, s))) w(permissionAdvice({ prefix: globalPrefix(opts, s), env, todo, shell: opts.shell }));
      else w(`  that did not finish. Run it yourself: ${s.manual}\n`);
      skipped++; break;
    }
    globalReady = true;
  }
  let glob = null;
  for (const i of todo) {
    w(`${i.name}:\n`);
    for (const s of i.steps) {
      let step = s;
      if (s.needsGlobal) {
        if (!globalReady) { w(`  needs zn-gate installed for your user first. Later: ${s.manual}\n`); skipped++; break; }
        if (!s.run) {
          glob = glob || globalInstall(env);
          step = glob.zn && fs.existsSync(glob.zn) ? { ...s, run: [glob.zn, ['hooks', 'install', i.id]] } : s;
        }
      }
      if (s.verify) {
        const why = await s.verify();
        if (why) { w(`  ${s.label}: not yet (${why}). The zn-gate plugin was left on.\n`); skipped++; break; }
        w(`  ${s.label}: yes\n`);
        continue;
      }
      if (!step.run) { w(`  ${s.label}: ${s.manual}\n`); skipped++; break; }
      if (!(await ask(`  ${s.label}: run \`${s.manual}\`?`))) { w(`  skipped. You can run it later: ${s.manual}\n`); skipped++; break; }
      const res = run(step, env);
      if (!(res === true || (res && res.ok))) {
        if (step.run && /source does not match/i.test(String(res && res.stderr || ''))) w(marketplaceMismatchAdvice(s.manual));
        else w(`  that did not finish. Run it yourself: ${s.manual}\n`);
        skipped++; break;
      }
      if (step.done) w(`  ${step.done}\n`);
    }
  }
  w('\n');
  const { check, report } = require('./check');
  const code = report(await check({ home: opts.home, env, cwd: opts.cwd, nodeVersion: opts.nodeVersion, hookNode: opts.hookNode }), w);
  return skipped ? 1 : code;
}

module.exports = { guide, plan, fromTemporaryCopy, _internal: { networkFailure, timeoutAdvice, NPM_NETWORK_FLAGS, permissionFailure, permissionAdvice, findProgram, globalInstall, cmp, runStep, spawnProgram, npmCli } };
