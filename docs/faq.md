# FAQ: update and remove zn-gate

Short answers to common questions about updating, running and removing
zn-gate. Each answer points to the page that has the details:
[upgrading.md](upgrading.md), [uninstall.md](uninstall.md),
[performance.md](performance.md) and [install-matrix.md](install-matrix.md).

Run every command in your own terminal, not through an AI agent. zn-gate refuses
to uninstall when an agent or a script runs it, and zn's hooks refuse
`zn hooks install` and a few other commands when an agent starts them.

## Quick answers

Each question links to its answer further down this page.

| Question | Short answer |
|---|---|
| [How do I update zn-gate?](#1-how-do-i-update-zn-gate) | Run `npm install -g zn-gate`, then `zn-gate check`. |
| [Do I have to do anything besides updating the package?](#2-do-i-have-to-do-anything-besides-updating-the-package) | Usually no. Check the release table if you skipped versions. |
| [When do I run `zn hooks install <agent>` again?](#3-when-do-i-run-zn-hooks-install-agent-again) | When a release adds or changes a hook. Running it again is safe. |
| [How do I update the Claude Code plugin?](#4-how-do-i-update-the-claude-code-plugin) | Through `/plugin` in Claude Code, then start a new session. |
| [Codex asks me to trust the hooks again. Is that normal?](#5-codex-asks-me-to-trust-the-hooks-again-is-that-normal) | Yes. Approve the hooks in `/hooks` in Codex. |
| [My agent stopped being protected after I changed my Node.js. What do I do?](#6-my-agent-stopped-being-protected-after-i-changed-my-nodejs-what-do-i-do) | Run `npx -y zn-gate check` and follow the fix it names. |
| [How do I remove zn-gate completely?](#7-how-do-i-remove-zn-gate-completely) | Run `npx -y zn-gate uninstall`, then `npm uninstall -g zn-gate`. |
| [Can I see what uninstall would do without changing anything?](#8-can-i-see-what-uninstall-would-do-without-changing-anything) | Yes. Add `--dry-run`. |
| [Does uninstall delete my vault or change my `.env` files?](#9-does-uninstall-delete-my-vault-or-change-my-env-files) | No. It keeps your vault unless you say yes, and it never edits `.env` files. |
| [Can I remove only one part?](#10-can-i-remove-only-one-part) | Yes. Remove the plugin, one agent's hooks, or the MCP wrapping. |
| [Where is my data?](#14-where-is-my-data) | On your computer. Only the optional cloud check sends text, and only when you turn it on. |
| [My agent cannot change a `.env` file from the shell. How do I edit it?](#19-my-agent-cannot-change-a-env-file-from-the-shell-how-do-i-edit-it) | Use the agent's own file tools, or edit it yourself. To load it, use `--env-file` or `dotenv -e`. |
| [How do I keep zn-gate's files in another folder?](#20-how-do-i-keep-zn-gates-files-in-another-folder) | Set `ZN_HOME` to a full path. Files already in `~/.zn` are not moved. |

## Update

### 1. How do I update zn-gate?

Run `npm install -g zn-gate`, and `pip install -U zn-gate` if you use the Python
package. Then run `zn-gate check`: every agent that is set up should say **OK**.
If you only ever run `npx -y zn-gate ...`, there is nothing to update. On a
machine without internet, run `npm install -g ./zn-gate-<new-version>.tgz --offline`
with the newer file (see [Install on a machine without internet](install-matrix.md#install-on-a-machine-without-internet)).
See [the short version](upgrading.md#the-short-version).

Example: update the npm package, then check. Here Claude Code is set up and
Codex CLI is not; the lines you see depend on the agents on your machine.

```bash
npm install -g zn-gate
zn-gate check
```

Expected output (shortened):

```text
zn-gate check: does zn stop your coding agent from reading a secret?

  OK Claude Code  blocked the .env file and allowed the ordinary file. Your agent would be told:
     "zn: ..."
  -  Codex CLI    zn is not set up for this agent. To protect it, run `zn hooks install codex` in your own terminal.
  ...

Your agent cannot read secret files such as .env through these tools. Nothing was sent anywhere.
```

**OK** means zn protects that agent; **-** means zn is not set up for it, and
the line gives the command that sets it up. See
[What you will see](check.md#what-you-will-see).

### 2. Do I have to do anything besides updating the package?

Most releases need nothing more. Look up your old and new versions in
[the table of releases](upgrading.md#what-each-release-asks-you-to-do). If you
update from a version older than 1.8.0, go through the rows of every release in
between.

### 3. When do I run `zn hooks install <agent>` again?

When a release adds or changes a hook. The release notes in the
[changelog](../CHANGELOG.md) say so and name the agent. Running it again is safe:
it updates zn's own entries and leaves the rest of your settings alone. See
[Run `zn hooks install <agent>` again](upgrading.md#run-zn-hooks-install-agent-again-when-a-release-changes-the-hook).

### 4. How do I update the Claude Code plugin?

Through Claude Code's plugin manager (`/plugin` inside Claude Code), then start a
new Claude Code session. You do not run `zn hooks install` for the plugin. Do not
keep both the plugin and the hooks of `zn hooks install claude-code`, because
both would run; remove the hooks with `zn hooks uninstall claude-code`.

### 5. Codex asks me to trust the hooks again. Is that normal?

Yes. Codex runs a hook only after you trust it, and it asks again when a hook is
new or has changed. Open Codex and approve the hooks in `/hooks`. Until you do,
Codex does not run the new or changed hook. See
[Codex asks you to trust the hooks again](upgrading.md#codex-asks-you-to-trust-the-hooks-again).

### 6. My agent stopped being protected after I changed my Node.js. What do I do?

A global npm package belongs to one Node.js version, so `nvm use`, a Homebrew
Node.js upgrade or a new install can leave the hook pointing at something that is
gone. Run `npx -y zn-gate check`: it names each agent that is not protected and
the command that fixes it. Usually that is `npm install -g zn-gate`, then
`zn hooks install <agent>`. See
[Node.js was upgraded, moved or removed](upgrading.md#nodejs-was-upgraded-moved-or-removed-nvm-fnm-homebrew).

Example: after the Node.js that the hook used was removed, the agent's line in
`npx -y zn-gate check` says **NOT protected** and gives this reason, with the
old path filled in:

```text
its hook cannot start: its Node.js (<path>) is no longer there
```

The repair, run in your own terminal, with the agent's name such as
`claude-code` or `codex`:

```bash
npm install -g zn-gate
zn hooks install claude-code
npx -y zn-gate check
```

The agent's line then starts with **OK** again. Every reason and its repair is
in [What each NOT protected line means](check.md#what-each-not-protected-line-means).

## Uninstall

### 7. How do I remove zn-gate completely?

Run `npx -y zn-gate uninstall` (or `zn-gate uninstall` if you installed it with
`npm install -g zn-gate`). It lists what it found, asks once before it removes
anything, puts back the wrapped MCP servers, removes the hooks and the plugin, and, if you have a vault,
asks a second, separate question about it. It then runs `zn-gate check` and prints the program removal as its last line.
It does not remove the program, edit your `.env` files or delete the `.zn` folder (apart from the launcher scripts in `~/.zn/hooks`, and the vault files if you say yes). Last, run `npm uninstall -g zn-gate` yourself to remove the program, and
then `pip uninstall zn-gate` if you also installed the Python package. Do not
remove the program first: your agent's settings would still point at a command
that is gone. See
[One step](uninstall.md#one-step-zn-gate-uninstall).

### 8. Can I see what uninstall would do without changing anything?

Yes. Add `--dry-run`: `npx -y zn-gate uninstall --dry-run`.

`--dry-run` is the one form that also works without an interactive terminal,
because it only prints the list. Without it, uninstall run by an agent or a
script changes nothing and stops:

```bash
npx -y zn-gate uninstall
```

Expected output, with exit code `77`:

```text
zn uninstall: Not allowed: zn-gate uninstall needs an interactive terminal. Open a terminal window yourself and run it there.
```

See [Common mistakes](uninstall.md#common-mistakes) and
[exit codes](exit-codes.md#set-up-and-check).

### 9. Does uninstall delete my vault or change my `.env` files?

It keeps your vault unless you answer yes to a second, separate question (the
default is no). That yes cannot be undone. It never edits your `.env` files. If
you moved their values into the vault with `env shadow`, put the real values back
first with `npx -y zn-gate env unshadow .env --backup <name>`. See
[Your `.env` files and the vault](uninstall.md#4-your-env-files-and-the-vault).

### 10. Can I remove only one part?

Yes. Go in this order, with the wrapped MCP servers first and the program last:

1. Put back wrapped MCP servers with `npx -y zn-gate init --revert`.
2. Remove the hooks of one agent with `npx -y zn-gate hooks uninstall <agent>`.
3. Remove the Claude Code plugin with `claude plugin uninstall zn-gate@usezn`.
4. Remove the program (`npm uninstall -g zn-gate`, then `pip uninstall zn-gate`)
   only when everything else is gone.

The MCP servers come first for a reason. A saved copy put back after the hooks
are removed could bring back zn's `secrets` server.

Afterwards, run `npx -y zn-gate check` to see what is left. See
[Piece by piece](uninstall.md#piece-by-piece).

### 11. In which order should I remove zn-gate?

Remove the hooks before the program. Run `npx -y zn-gate uninstall` in your own terminal first: it puts back the MCP servers that zn-gate wrapped, then removes the hooks and the Claude Code plugin. It asks once before it removes anything, and, if you have a vault, again before it deletes the vault. It does not remove the program: only after that, run `npm uninstall -g zn-gate` yourself.

If you remove the program first, the hooks stay in your agent's settings. The agent can then be blocked from running commands, because part of zn-gate is missing. If that happens, run `npm install -g zn-gate` to put the program back, then run `npx -y zn-gate uninstall`. To remove only one part, see [Piece by piece](uninstall.md#piece-by-piece).

### 12. How do I remove zn-gate from one agent only?

Run `npx -y zn-gate hooks uninstall <agent>` in your own terminal: it removes
the hooks of that agent only. When it changes the settings file, it writes a backup
copy of that file first.
The Uninstall column of [the table by agent](by-agent.md) has the name and the
command for each of them, for example `claude-code`, `cursor`, `opencode` or
`gemini`. For Claude Code installed as a plugin, remove the plugin instead:
`claude plugin uninstall zn-gate@usezn`. Then run `npx -y zn-gate check`: the agent
is listed as not set up, with the command to set it up again. Details are in
[Piece by piece](uninstall.md#piece-by-piece).

## Performance

### 13. Does zn-gate slow my agent down?

Each time your agent calls a tool, it starts zn's hook and waits for it: once before
the call and once after it, with the tool's output. On the reference run in
[performance.md](performance.md#results) (a GitHub Actions Linux runner), the median
hook took 53 to 83 ms, depending on the agent and the size of the output, and a bare
`node -e ""` took 24 ms of that: most of the wait is Node.js starting, not zn. Your
times will differ, because your machine is not that runner; the page has the times for
Claude Code, Codex CLI and Cursor, and the commands to
[measure them on your own machine](performance.md#run-it-yourself). OpenCode is not in
the table: its zn plugin runs inside the OpenCode process, so no hook process is
started. The agent hooks never use the cloud check, so they never wait for the network.
`npx -y zn-gate check` shows the [decision time](check.md) on your machine; it does not
include process startup, so it is not the whole wait your agent sees.

## Your data

### 14. Where is my data?

The check runs locally on your machine unless you turn on the optional cloud check.

With the cloud check on, the text of `analyze_prompt` and `zn-gate analyze` calls is sent. zn-gate first removes the secrets it detects.

Tool output is sent only if both of these are true:

- you ran `zn-gate connect`, and
- you also set `hooks.cloudCheckToolOutput: true` in your own `~/.zn/config.json`.

That setting is off by default, also for users who already connected. Otherwise nothing from tool output is sent.

See [What leaves your machine](../README.md#what-leaves-your-machine) for the full list, and [Turn on the optional cloud check](connect.md) to turn it on or off.

## Commands that never need the network

These commands work offline. In the npm package they make no network call:

| Command | What it does |
|---|---|
| `npx -y zn-gate --help` | Prints the list of commands. |
| `npx -y zn-gate --version` | Prints the version. |
| `npx -y zn-gate status` | Shows the engine, the endpoint and whether an API key is saved. It only reads local state. |
| `npx -y zn-gate scan [path]` | Scans files on this machine with the local rules. |

Other commands are not listed here. `stats` is left out because, if you turn on
sharing, it can send daily counts. `scan --package` downloads the package from the
npm registry, and `init` runs `npm install -g zn-gate` if you confirm that step.
The cloud check is also left out. For the full
picture, see [Example: running offline and with the cloud check off](examples/offline-and-local-only.md#the-default-nothing-leaves-your-machine).

### 15. Does zn-gate work without internet?

The protection does: the hooks and `zn-gate analyze` with the local check,
which is the default, run on your machine and need no connection. What needs
internet is the optional cloud check of `zn-gate analyze`, `zn-gate connect`
and the team commands that join or sync with a zn organization. On a computer
without internet, leave the cloud check off: with it off, the hooks and
`zn-gate analyze` send nothing to usezn.com. Two other opt-in features send data
there: sharing of daily counts (off by default), which `zn-gate stats share on`
turns on and after which `zn-gate stats` sends the counts, and
`zn-gate team join`, which uploads audit metadata and, with your consent at join, a short status report (zn-gate version, OS, policy state, which agents have hooks; no paths, no names). See
[Install on a machine without internet](install-matrix.md#install-on-a-machine-without-internet)
for the full list and the offline install steps.

## Hooks

### 16. What do zn-gate's hooks do, and where do they live?

A hook is an entry that your coding agent runs at fixed points: when you send a prompt, before a tool call, and after a tool returns its output. zn-gate's hook passes that event to zn-gate, which checks it and can block it. Each agent keeps its hook entries in its own settings file: your user settings, or, with `--project`, the settings of one project folder.

To see every zn hook, the file it is in and whether it works, run `npx -y zn-gate check --hooks`. It only reads files. The small launcher script that runs the hooks is in `~/.zn/hooks`. For the command, see [`hooks`](cli.md#hooks).

### 17. How do I turn the hooks off for one project, or for a while?

For one project, go to that project's folder and run `npx -y zn-gate hooks uninstall <agent> --project`, with the agent's name, for example `claude-code`. Your user hooks stay in place.

zn-gate has no pause switch. To turn the hooks off for a while, run `npx -y zn-gate hooks uninstall <agent>`, and later run `zn-gate hooks install <agent>` to turn them back on. With the Claude Code plugin, `claude plugin disable zn-gate@usezn` turns off the plugin's hooks, and `claude plugin enable zn-gate@usezn` turns them back on.

Run these commands in your own terminal: zn-gate refuses to change hooks when an agent runs them. While the hooks are off, the agent's actions are not checked by zn-gate. Run `npx -y zn-gate check` afterwards to see what is protected.

## Logs and blocks

### 18. Where do I see what was blocked?

Run `npx -y zn-gate why` in your own terminal. It explains the last block in plain words: what was stopped, why, and what to do next. To explain one specific block, give its id from the records that `npx -y zn-gate evidence --export` prints. Without an id, `why` explains the last block; if there is no block yet, it says so.

To count what zn-gate did over the last days, run `npx -y zn-gate stats`. It shows the checks, the blocks and the secrets replaced. Use `--days` to change the period. The options and exit codes are in the command line reference: [why](cli.md#why) and [stats](cli.md#stats).

Every decision is also written to the decision log on your computer, `~/.zn/evidence.jsonl`. The log stays local, and `npx -y zn-gate evidence --verify` checks that its records have not been changed. See [files and folders](files-and-folders.md).

## Environment files

### 19. My agent cannot change a `.env` file from the shell. How do I edit it?

A shell command that names a project `.env` or `.gemini/.env` is refused unless zn can tell it only reads or touches the file. zn cannot know what a shell really runs, so it does not try to judge a write. This covers redirections (`>`, `>>`), `tee`, `sed -i`, `cp`, `Set-Content`, and any other program that names the file, such as an interpreter, `awk` or `curl -o`. The block message says `Edit .env with the file editor tool; shell writes to .env files are blocked` or `zn cannot tell whether this command writes .env`. Nothing was written.

To change the file, do one of these:

- Ask your agent to use its own file tools (the editor, write, edit or patch tool). zn applies the edit to the file on disk and judges the file it would leave, so these writes can pass. An edit that would set a loader variable such as `LD_PRELOAD` for the agent is still refused.
- Edit the file yourself in your own terminal or editor.

To load a `.env` without writing it, use a command that only reads it. These pass:

- the `--env-file` option of `node`, `bun`, `deno`, `docker` and `podman`, for example `node --env-file=.env app.js`;
- `-e` or `-f` of `dotenv` and `dotenv-cli`, for example `dotenv -e .env -- npm start`;
- `dotenvx run -f .env -- npm start`.

These stay refused when they name a project `.env`:

- `source .env` and `. .env`. They run the file as shell code, which can rewrite the file itself. Use `--env-file` or `dotenv -e` instead.
- `python3 -m venv .env`. Give the virtual environment another name, for example `python3 -m venv .venv`. This also applies when `.env` is a folder. Listing it, reading it, removing it and running the environment with `source .env/bin/activate` still pass.

Separate from this, a command that reads a `.env` holding plain-text secrets is still blocked: see [section 6 of troubleshooting](troubleshooting.md#6-your-agent-was-blocked-env-holds-plain-text-secrets). More in [the block messages](troubleshooting.md#zn-cannot-tell-whether-this-command-changes-env-so-shell-writes-to-env-files-are-blocked) and the [threat model](threat-model.md).

## Where zn-gate keeps its files

### 20. How do I keep zn-gate's files in another folder?

Set the `ZN_HOME` environment variable to the folder you want, as a full path, before you start zn-gate or your agent. A relative path is read from the folder you run zn-gate in, so it can point somewhere else next time.

In Bash or Zsh, for the current shell (add the line to your shell profile, for example `~/.bashrc` or `~/.zshrc`, to keep it):

```bash
export ZN_HOME="$HOME/zn-state"
```

In PowerShell, for the current session, and then for your user account in new terminals:

```powershell
$env:ZN_HOME = Join-Path $HOME 'zn-state'
[Environment]::SetEnvironmentVariable('ZN_HOME', (Join-Path $HOME 'zn-state'), 'User')
```

Start your agent from a terminal where `ZN_HOME` is set, so its hooks use the same folder. On Windows, choose a folder on a local NTFS drive, see [the vault message on Windows](troubleshooting.md#zn-could-not-make-the-vault-private-to-your-windows-account).

zn-gate does not move the files that are already in `~/.zn`. It starts with an empty folder at the new place, and the old files stay where they are. A few settings and records are always read from `~/.zn` in your own home folder, whatever `ZN_HOME` says. [Files and folders](files-and-folders.md) lists what is in the folder, and the `ZN_HOME` row in [All environment variables](cli.md#all-environment-variables) shows what it changes.
