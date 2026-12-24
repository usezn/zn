# Check that it works

After you install zn-gate for your coding agent, run:

```bash
npx -y zn-gate check
```

(or `zn-gate check` if you installed it with `npm i -g zn-gate`).

On this page:

- [What it does](#what-it-does)
- [What you will see](#what-you-will-see)
- [Machine-readable output](#machine-readable-output)
- [Agent versions](#agent-versions)
- [List every installed hook](#list-every-installed-hook)
- [What each NOT protected line means](#what-each-not-protected-line-means)
- [Reading the Active Engine line](#reading-the-active-engine-line)
- [If something fails](#if-something-fails)
- [If your agent needs a value from `.env`](#if-your-agent-needs-a-value-from-env)
- [Related](#related)

## What it does

zn-gate makes a temporary folder with two files: a `.env` file that holds a fake key (`ZN_CHECK_EXAMPLE_KEY=zn-check-fake-value-not-a-real-key`) and an ordinary `README.txt`. For each agent set up for your user, it asks zn's hook to let the agent read each file, the same way your agent asks. An agent counts as protected only when the `.env` file is blocked and the ordinary file is allowed.

- **Claude Code**: zn-gate checks the zn-gate plugin, or the hooks of `zn hooks install claude-code`. It also notices when the plugin is turned off and when a Claude Code setting turns hooks off. If your hooks were installed by an older zn-gate and lack the check for typed skills and commands, it suggests running `zn hooks install claude-code` again. When the plugin is a different version from the zn-gate command, it adds a note that says which one to update: the plugin (`claude plugin update zn-gate@usezn`) when it is older, or the command (`npm install -g zn-gate@latest`) when it is older. This alone does not make Claude Code NOT protected.
- **Codex CLI and Cursor**: zn-gate checks the hooks of `zn hooks install`. A zn-gate plugin for Cursor is reported as **NOT protected** and is never run (see [Cursor plugin](#cursor-plugin)).
- **What it runs**: for Claude Code, Codex CLI and Cursor it runs the hook that is installed, exactly as your agent would. For the Claude Code plugin, that is the PreToolUse command of the plugin's `hooks/hooks.json`, run the way Claude Code runs it (see [Claude Code plugin](#claude-code-plugin)). On Windows, a hook installed as `zn hook <agent>` is not started; zn-gate checks zn's rules for it instead and says so in the output. A hook that cannot start, or that blocks every file because part of zn is missing, is reported as **NOT protected**.
- **OpenCode**: zn-gate checks zn's rules. The zn plugin runs inside OpenCode, so it is not started here. With OpenCode 2.x installed, it also checks that the plugin file has the 2.x hooks, because OpenCode 2.x does not load a plugin written for 1.x (see [What each NOT protected line means](#what-each-not-protected-line-means)).
- **Managed setups**: when your organization deploys zn through managed configuration (Claude Code managed settings, Cursor's enterprise `hooks.json`, Codex's `requirements.toml`), `zn-gate check` counts the agent as set up and names the file ("zn is installed through your organization's managed configuration"). `zn-gate status` lists it too. If zn is also set up for your user, both run, and the check says so. Policy sent only through MDM profiles, the Windows registry or an agent's cloud is not seen. If the managed hooks are broken, the line ends with: ask your administrator to repair the managed configuration (<file>). Nothing is written.
- **What it leaves alone**: it checks the setup for your user and the managed configuration files above. A setup made for one project only (`--project`) is listed but not run.
- **Nothing changes**: zn-gate sends nothing over the network and no setting changes. Besides the installed zn hooks it tests (above), the only agent program it starts is `<agent> --version` for each agent it finds, to read the version (see [Agent versions](#agent-versions)), with no tokens, with updates and update notices turned off, and stopped after 2 seconds; no agent session is started. The folder is deleted at the end. The one thing that stays is described in [What check writes to the decision log](#what-check-writes-to-the-decision-log).

## What check writes to the decision log

The test requests go through the real zn hooks, so they are recorded like any other decision. For each agent whose hook runs, the blocked request for the fake `.env` file is added to your local decision log (`evidence.jsonl` in the `.zn` folder, or in the folder `ZN_HOME` names). The request for the ordinary file is allowed and is not logged. There are eight agents with hooks (six supported, two experimental), so one `zn-gate check` can add up to eight records, one per agent whose hook ran. They show the agent, the `read` tool and the verdict `block`.

- **They stay on your machine.** Like the rest of the log, they are never sent anywhere.
- **They look like real blocks.** zn does not mark them as test records, and the preview in the record holds only the event and the tool, not the folder or the fake key. You can tell them apart by their time: they are written within a few seconds of each other, at the moment you ran the check.
- **`zn-gate why` can explain one.** With no id, `zn-gate why` explains the last block in the log. If you ran the check after your last real block, that is one of these test records.
- **Nothing else is added.** No setting changes, and the fake key is not stored.

## What you will see

```text
zn-gate check: does zn stop your coding agent from reading a secret?

  OK Claude Code  blocked the .env file and allowed the ordinary file. Your agent would be told:
     "zn: ..."
  -  Codex CLI    zn is not set up for this agent. To protect it, run `zn hooks install codex` in your own terminal.
  -  Cursor       not found on this machine
  ...

Your agent cannot read secret files such as .env through these tools. Nothing was sent anywhere.
```

- **Decision time**: the line after the agents gives how long zn takes to decide each tool call, as p50 and p95 of the last 100 calls on this machine. This is decision time only. It does not include process startup, writing the response to your agent, or saving stats and evidence, so it is not the whole delay your agent sees. It is measured locally and stored only as numbers in `~/.zn/stats.json`. Until zn has checked a tool call, it says `no data yet`. With `ZN_STATS=off` it says that nothing is measured.
- **OK**: zn is protecting that agent. The quoted text is what your agent is told when it tries to read the file.
- **-**: zn is not set up for that agent (neither for your user nor in managed configuration), or only for one project. The line gives the command that sets it up for your user. If you only ran zn-gate with `npx`, that command starts with `npm install -g zn-gate`, because `zn hooks install` needs zn-gate installed for your user. An agent that is not on this machine is listed as *not found on this machine*.
- When an agent is found but not set up, the summary points to `npx -y zn-gate init`, which shows each step and asks before it runs one.
- **X ... NOT protected**: zn is set up but would not protect the agent. The line says why and what to run to fix it. Every reason is explained in [What each NOT protected line means](#what-each-not-protected-line-means). When a hook cannot start because the Node.js it was installed with is gone (for example after `nvm uninstall`), the fix is a fresh `npm install -g zn-gate` and then `zn hooks install <agent>`, since the old Node.js took its `zn` with it.

### Reading the symbols

| You see | What it means |
| --- | --- |
| `OK` | zn is protecting that agent: it blocked the `.env` file and allowed the ordinary file. |
| `"zn: ..."` | The text your agent is told when it tries to read the file. |
| `-` | zn is not set up for that agent, or only for one project. The line gives the command that sets it up for your user. |
| `not found on this machine` | That agent is not on this machine. |
| `X ... NOT protected` | zn is set up but would not protect the agent. The line says why and what to run. See [What each NOT protected line means](#what-each-not-protected-line-means). |
| `...` | More agents, one line each. |
| `Nothing was sent anywhere.` | Nothing is sent over the network. |

For the full explanation of each line, read the list above and the rest of this page.

`zn-gate check` exits with 0 only when every agent that is set up for your user is protected. If no supported coding agent is installed, it says so and exits with `1`: see [No coding agent installed](exit-codes.md#no-coding-agent-installed).

## Machine-readable output

```bash
zn-gate check --json
```

`doctor --json` works too. It prints one JSON object on stdout and nothing else, built from the same check as the text output, so it is safe to use in a script, in CI or to paste into a support request. The exit code is the same as in the text form. It has no secret values, and your home folder is shown as `~`.

```json
{
  "schema": 1,
  "zn_gate_version": "1.14.1",
  "node_version": "22.11.0",
  "exit_code": 1,
  "protected": false,
  "agents": [
    {
      "id": "claude-code",
      "name": "Claude Code",
      "state": "not-protected",
      "protected": false,
      "reason": "its zn hook is turned off in ~/.claude/settings.json",
      "fix": "run `zn hooks install claude-code` in your own terminal",
      "message": "",
      "notes": [],
      "checked": true
    }
  ],
  "warnings": [],
  "project_rules_errors": [],
  "settings_file_errors": [],
  "test_folder_removed": true
}
```

- `schema`: the version of this format. It changes only when a field is removed or changes meaning.
- `zn_gate_version`, `node_version`: the versions that ran the check.
- `exit_code`: `0` when at least one agent is set up and every agent that is set up is protected, `1` otherwise (also when a project rules file has errors, or when your `~/.zn/config.json` exists but cannot be used). The process exits with this value.
- `protected`: `true` when `exit_code` is `0`.
- `agents`: one entry per supported agent, with `id`, `name`, and `state`: `protected`, `not-protected`, `not-set-up`, `project-only` (set up for one project only) or `not-found` (the agent is not on this machine).
- Per agent: `protected` (`true` only for the `protected` state), `reason` (why it is not protected, or empty), `fix` (what to run, or empty), `message` (what the agent is told when it tries to read the fake key, only when protected), `notes` and `checked`.
- `warnings`: the same warnings the text form prints, for example about an old Node.js.
- `project_rules_errors`: errors in the project rules file, if any.
- `settings_file_errors`: your `~/.zn/config.json` (or the one `ZN_HOME` names) when it exists but is broken, empty, not a JSON object or not readable. Empty when there is no such file or it is fine.
- `test_folder_removed`: whether the temporary test folder was deleted.

## Agent versions

Under each agent it finds, `zn-gate check` shows the version of that agent on your machine and the version zn-gate was last tested with ([the list](compat.md#agent-compatibility) names them; the source is `lib/agents/tested-versions.json` in the package):

```text
  OK Codex CLI    blocked the .env file and allowed the ordinary file. Your agent would be told:
     "zn: ..."
     version 0.170.0, newer than 0.163.0, the last version zn was tested with. It may still work. If a hook does not run, report it at https://github.com/usezn/zn/issues
  -  Cursor       zn is not set up for this agent. To protect it, run `zn hooks install cursor` in your own terminal.
     version: not found
```

- **Newer than tested**: the agent may still work. If a hook does not run, report it at the link in the line.
- **Older than tested**: if a hook does not run, update the agent first, then report it.
- **not found**: zn could not read a version, which is not an error. Agents without a command that prints a version (Cursor and ZCode, for example) always say so.
- **How it reads the version**: it runs only `<agent> --version`, found on your PATH outside the project folder, with a 2-second limit, in an empty folder, with none of your environment variables except the PATH and your home folder (on Windows also SystemRoot, ComSpec, PATHEXT, APPDATA and LOCALAPPDATA, which programs there need to start), and with update checks turned off. It changes nothing, and zn sends nothing over the network.

## List every installed hook

```bash
zn-gate check --hooks
```

The other name of the command, `doctor`, works with it too. It lists every zn hook set up for your agents, one line per hook event, and says whether each one is working. It only reads your agents' settings files and zn's launcher files: it runs no hook, changes nothing and sends nothing. It looks at the settings for your user and, in the folder you run it from, at the project settings.

Here is a real run on a test machine with two fictional setups: a Claude Code hook whose launcher was written by an older zn-gate, and a Codex hook whose launcher file was removed. The home folder is shown as `~`.

```text
zn hooks installed on this machine (nothing was run or changed):

Claude Code (user): ~/.claude/settings.json
  STALE  PreToolUse [^(Bash|PowerShell|Monitor|Read|Grep|LSP|Edit|MultiEdit|Write|NotebookEdit|WebFetch)$|^mcp__.*]  '~/.zn/hooks/zn-hook-claude-code.sh' PreToolUse
  STALE: the launcher records the zn-gate runner but not the other files the hook loads, so a change to one of them would not be seen: run `zn hooks install claude-code` to record them.
    Fix: run `zn hooks install claude-code` in your own terminal.

Codex CLI (user): ~/.codex/hooks.json
  BROKEN PreToolUse [^(Bash|apply_patch|mcp__.+)$]  '~/.zn/hooks/zn-hook-codex.sh' PreToolUse
  BROKEN: its hook cannot start: its launcher script (~/.zn/hooks/zn-hook-codex.sh) is missing or was changed.
    Fix: run `zn hooks install codex` in your own terminal.

0 OK, 1 stale, 1 broken.
To remove the hooks of an agent instead, run `zn hooks uninstall <agent>`.
```

How to read it:

- The first line of each block names the agent, whether the hook is in your user settings (`user`) or in the project settings (`project`), and the settings file it was read from.
- Each hook gets one line: its status (`OK`, `STALE` or `BROKEN`), the event (`PreToolUse`), the matcher in brackets (the pattern of tool names the hook applies to), and the command the agent runs.
- A line that is not `OK` is followed by the reason and the `Fix:` line. Run the fix in your own terminal, then run `zn-gate check --hooks` again.
- The last line before the tip counts the hooks: `X OK, Y stale, Z broken.` Here one hook is stale and one is broken, so the exit code is `1`.
- A healthy hook has the same layout with `OK` at the start and no reason lines.

- **OK**: the hook points at files that exist, and its launcher is the one this zn-gate writes.
- **STALE**: the hook still works but was written by an older zn-gate, or runs an older copy of it. Run the fix to bring it up to date.
- **BROKEN**: the hook cannot run, is turned off, is written twice for the same event, points at a file or Node.js that is gone, or is in a settings file zn cannot read (for example, one that is not valid JSON). Run the fix; if the settings file is not valid JSON, repair it first. If you no longer want zn for that agent, run `zn hooks uninstall <agent>` instead.

Plain `zn-gate check` (without `--hooks`) ends with one line about the same hooks, and prints it only when at least one hook is installed. It does not change the exit code of `check`.

```text
Hooks: 3 OK, 1 stale, 0 broken. Run zn-gate check --hooks for details.
```

The exit code of `check --hooks` is `0` when every hook is OK (or none is set up) and `1` when any is stale or broken. For a test that zn really blocks a secret, run `zn-gate check` without `--hooks`.

### When to run it

Run `zn-gate check --hooks` when:

- You have just run `zn hooks install <agent>`, to confirm every hook for that agent says `OK`.
- You upgraded zn-gate (for example with `npm install -g zn-gate@latest`) and want to see whether an agent's hook still uses the older launcher. Such a hook shows `STALE`.
- You changed or removed Node.js (for example with `nvm uninstall`). A hook that points at the old Node.js shows `BROKEN`; the fix is `npm install -g zn-gate` followed by `zn hooks install <agent>`.
- `zn-gate check` reports an agent as **NOT protected** and you want to see which hook is at fault.

It is safe to run at any time, as often as you like, including in scripts: it changes nothing, and the exit code tells a script whether a hook needs attention.

## What each NOT protected line means

A line that starts with `X` and says **NOT protected** gives one reason and one repair. Parts in angle brackets, such as `<file>`, are blanks that zn-gate fills in. Run every repair in your own terminal, then run `npx -y zn-gate check` again. Each reason below is quoted as zn-gate prints it.

### The hooks are set up but cannot run

- **The read check is missing.**

  ```text
  zn's hooks are there, but not the one that checks reading files (<event>)
  ```

  zn's hooks are installed for that agent, but the one that runs before a file is read is not among them. Run `zn hooks install <agent>` again.

- **The Node.js or the zn-gate files the hook uses are gone.**

  ```text
  its hook cannot start: its Node.js (<path>) is no longer there
  its hook cannot start: its zn-gate files (<path>) is no longer there
  its hook cannot start: its Node.js (<path>) is no longer there, so zn now blocks the tool calls and prompts instead of checking them
  ```

  The last form is a Codex CLI or Claude Code hook that goes through zn's launcher script, which blocks the agent's tool calls and prompts (instead of letting them run unchecked) when the Node.js it was installed with is gone. The launcher never runs a `zn` it finds on your PATH instead. Until you repair it, the agent cannot run commands.

  A second form appears when the zn-gate files changed after the hooks were installed (the launcher keeps the SHA-256 of the runner file and of every other file the hook loads, the code and data under `lib/`, `package.json` and `bin/cli.js`, and runs a file only if it still matches; the inline PowerShell hooks on Windows check neither the runner nor the other files):

  ```text
  its hook is blocking tool calls and prompts: zn-gate changed since the hooks were installed (<path> no longer matches the launcher), so zn will not run it
  ```

  When the runner is intact but another file differs from the list, or is gone, the line names up to three of them:

  ```text
  its hook blocks the tool calls and prompts that load a zn-gate file that changed since the hooks were installed (lib/rules.js no longer match the launcher), and zn will not run it then
  ```

  The hook reads only the files it loads, so a changed file that nothing has loaded yet does not stop it, but `zn-gate check` reads the whole list. A file added after the install is a note, not a block. A launcher written by an older zn-gate records only the runner; the check then adds a note that says so, and `zn hooks install <agent>` records the rest.

  `npm update -g zn-gate` refreshes the launchers by itself (a short install step), so you normally never see this after an update. You see it if the file was edited, or if the update ran with `--ignore-scripts` or with bun (which skip it), or if you installed or updated with `sudo` (the step does not change your files then). Run `zn hooks install <agent>` again in your own terminal to record the new files.

  pnpm also skips the install step but keeps the previous version's folder, so there the hooks keep running the previous version's runner (with its older rules) and the check stays **OK**, with a note on that agent's line:

  ```text
  the hooks run zn-gate <old version>, older than this zn-gate <version>: run `zn hooks install <agent>` to use the new one
  ```

  Run `zn hooks install <agent>` again in your own terminal to switch to the new version.

  The first form usually happens after you removed or upgraded Node.js with a version manager such as nvm: the old Node.js took its copy of zn-gate with it. The repair is:

  ```text
  install zn-gate again for the Node.js you use now: run `npm install -g zn-gate`, then `zn hooks install <agent>`, in your own terminal
  ```

- **A project hook is a bare `zn hook`.**

  ```text
  the hook in <file> is a bare `zn hook <agent>`, so where zn or Node.js cannot start, <Agent> runs the call unchecked
  ```

  The hooks file of the project you are in (written by an older zn-gate, or by hand) runs `zn hook <agent>` with no start guard. Where `zn` or Node.js cannot start, the command fails with exit code 127 and the agent runs the call with no check. Run `zn hooks install <agent> --project` again in that project: it writes the same command inside a guard that blocks instead. When the agent is set up for your user, this shows as a note under **OK**; when it is not, the line is **NOT protected**.

- **OpenCode 2.x does not run the zn-gate plugin.**

  ```text
  OpenCode <version> does not run the zn-gate plugin in <file>: it was written for OpenCode 1.x, and OpenCode 2.x loads only plugins written for its own plugin API, so nothing of zn protects OpenCode
  run `zn hooks install opencode` in your own terminal (it writes a plugin that OpenCode 2.x loads), restart OpenCode, then run `zn-gate check` again
  ```

  OpenCode 2.x is installed (zn-gate read its version with `opencode --version`) and the zn-gate plugin in your OpenCode folder is one that an earlier zn-gate wrote for OpenCode 1.x. OpenCode 2.x logs that it cannot load it, so none of zn's checks run. Update zn-gate, run `zn hooks install opencode` again, then restart OpenCode. `zn-gate check` does not start OpenCode, so it reads the plugin file and the version, not OpenCode's log.

- **A project hook was modified.**

  ```text
  the zn hook in <file> was modified (it is not the guard zn writes); run `zn hooks install <agent> --project` again in that project
  ```

  The hook in the project file looks like zn's start guard but is not exactly the command zn writes (someone edited it). `zn-gate check` never runs a project file, so it cannot tell what the edit does. Run `zn hooks install <agent> --project` again: it replaces the command with the exact guard. It is a note under **OK** when the agent is set up for your user, and **NOT protected** otherwise.

- **A plugin starts its hook with a program by name (ZCode, Claude Code).**

  ```text
  the zn-gate plugin starts its PreToolUse hook with `sh` by name, so a program or script in a relative or empty PATH entry, or in the folder the agent runs in, could run in its place and skip zn
  update the plugin: run `claude plugin marketplace remove usezn`, `claude plugin marketplace add usezn/zn#plugin-v1.18.0` and `claude plugin install zn-gate@usezn` in your own terminal; if `zn-gate check` still reports this, use zn's hooks instead: run `npm install -g zn-gate`, then `zn hooks install claude-code`, then `claude plugin disable zn-gate@usezn`, all in your own terminal, then run `zn-gate check` again
  update the plugin: install the zn-gate plugin again in ZCode (Settings, Plugins), then run `zn-gate check` again
  ```

  The agent looks a bare program name up on its own PATH before zn's hook runs, so zn cannot clean that lookup. `zn-gate check` reads the plugin's `hooks/hooks.json` and accepts only the form zn's plugins use: a system shell by its full path (`/bin/sh`, `/bin/bash`, `/bin/dash` or the same under `/usr/bin`), with no option, nothing in front and no `*`, `?` or `[`, running a script that is a file inside the plugin folder (links are followed, so a link out of the folder does not count). Anything else is reported, and the hook is not run: a program by name, `env` or another program that starts the next one, code given inline (`sh -c`, `node -e`), a script outside the plugin folder or a relative one, a `NAME=value` in front, or a shell command line with `;`, `&`, `|`, `<`, `>` or a command substitution. On Windows, a Claude Code hook must also say `"shell": "bash"`. For ZCode, install the plugin again (Settings, Plugins). For Claude Code, update the plugin (`claude plugin marketplace remove usezn`, `claude plugin marketplace add usezn/zn#plugin-v1.18.0`, `claude plugin install zn-gate@usezn`; since zn-gate 1.14.0 it starts its hooks with `/bin/sh`), or use zn's hooks.

- **The ZCode plugin's hook program is not on this computer.**

  ```text
  the zn-gate plugin starts its hook with /bin/sh, which is not on this computer, so the hook cannot start
  the ZCode plugin needs a system with /bin/sh (macOS, Linux) or Windows PowerShell; elsewhere use `zn hooks install zcode` in your own terminal, then run `zn-gate check` again
  ```

  The ZCode plugin has two hooks for every event: one starts `/bin/sh` (macOS and Linux) and one starts the Windows command interpreter by its full path (`C:\Windows\System32\cmd.exe`, Windows), which runs `scripts/zn-hook.cmd`: it starts Node.js directly and, when Node.js is not in its usual install folder, runs the Windows PowerShell by its full path. Earlier plugin versions started the PowerShell directly, and `zn-gate check` accepts that too. On each system only the matching one can start. If your Windows folder is not `C:/Windows`, or the program is missing, use `zn hooks install zcode` instead.

- **The ZCode plugin has no PreToolUse hook.**

  ```text
  the zn-gate plugin has no PreToolUse hook in <plugin folder>/hooks/hooks.json, so ZCode runs no zn check before tool calls
  the PreToolUse hook of the zn-gate plugin in <plugin folder>/hooks/hooks.json is not the hook the plugin ships (`/bin/sh ${ZCODE_PLUGIN_ROOT}/scripts/zn-hook.sh PreToolUse`, turned on, for every tool), so ZCode runs no zn check before tool calls
  the PreToolUse hook of the zn-gate plugin in <plugin folder>/hooks/hooks.json is not the hook the plugin ships (`cmd.exe ... scripts/zn-hook.cmd PreToolUse`, turned on, for every tool), so ZCode runs no zn check before tool calls
  install the zn-gate plugin again in ZCode (Settings, Plugins), then run `zn-gate check` again
  ```

  The plugin's hooks file is missing, unreadable or was edited. Installing the plugin again restores it.

- **The hook starts PowerShell by name (Windows, written by an older zn-gate).**

  ```text
  its hook command starts powershell.exe by name (written by an older zn-gate), so a powershell.exe in the project folder could run in its place
  ```

  zn-gate 1.13 and earlier wrote Windows hook commands that start `powershell.exe` without its full path. Codex runs them through `cmd.exe`, and several agents start them directly; both look in the current folder first, which is usually the project. Run `zn hooks install <agent>` again: the new command names the system PowerShell by its full path.

- **The launcher script of the hook is gone.**

  ```text
  its hook cannot start: its launcher script (<path>) is missing or was changed
  ```

  A Codex CLI or Claude Code hook calls a small script that `zn hooks install <agent>` writes under `~/.zn/hooks`. If the script was deleted or edited, run `zn hooks install <agent>` again.

- **The static launcher program of the hook is gone (Linux).**

  ```text
  its hook cannot start: its launcher program (<path>) is missing
  ```

  On Linux, the Claude Code and ZCode hooks start a small program, `~/.zn/hooks/zn-hook-launcher`, that `zn hooks install <agent>` copies there. If it was deleted or is no longer executable, the agent cannot start the hook: run `zn hooks install <agent>` again.

- **Antigravity runs the hook command without a shell, and the launcher path is in quotes.**

  ```text
  its hook cannot start: Antigravity runs the command without a shell, so the quotes around the launcher path (<path>) become part of the file name and the hook never runs
  ```

  An older zn-gate wrote the Antigravity launcher path in quotes. Antigravity does not read quotes, so the hook never starts. Run `zn hooks install antigravity` again: it writes the path without quotes.

- **zn's Antigravity hook is turned off.**

  ```text
  zn's hook is turned off in <file> ("enabled": false on the hook "<name>"), so Antigravity skips it and zn does not protect Antigravity
  ```

  Antigravity documents `"enabled": false` as a way to disable a hook without removing it, and then runs nothing for it. Fix: run `zn hooks install antigravity` in your own terminal (it turns the hook back on), or set "enabled" to true on that hook, then run `zn-gate check` again. If another enabled Antigravity hook also runs before tool calls, `zn-gate check` adds a note: Antigravity does not document the order of hooks or which answer wins, so zn cannot tell whether its deny holds against that hook.

- **Antigravity cannot start the hook command, for example because the home folder has a space.**

  ```text
  its hook cannot start: Antigravity runs the command without a shell, split on spaces, so this one (<command>) is cut in the wrong place and never runs
  ```

  Antigravity starts a hook by splitting the command on spaces, with no shell and no quotes, so a launcher path with a space in it (for example under `/Users/Example User`) never starts. `zn hooks install antigravity` now refuses to write such a command. Choose a folder whose path has no spaces and run `ZN_HOOK_DIR=<that folder> zn hooks install antigravity` in your own terminal; the fix line says the same: if the path of your home folder has a space, choose a folder with no spaces and run `ZN_HOOK_DIR=<that folder> zn hooks install antigravity` in your own terminal; otherwise install zn-gate again and run `zn hooks install antigravity`.

- **The hook calls `zn`, and `zn` is not installed.**

  ```text
  its hook runs `zn`, and there is no `zn` on your PATH
  ```

  Same repair as above. You may have run zn-gate only with `npx`, which does not install the `zn` command.

- **The hook started but failed.**

  ```text
  its hook cannot start (<reason>)
  the installed hook did not block the read of .env
  the installed hook blocks everything, ordinary files too, so part of zn is missing or broken
  ```

  zn-gate ran the installed hook the way your agent runs it. The first line says it could not start, the second that it let the fake `.env` through, the third that it blocked even the ordinary file. For all three, reinstall zn-gate and the hooks as in the previous reason.

- **zn's own rules let the fake `.env` through.**

  ```text
  zn did not block the read of .env
  install zn-gate again: run `npm install -g zn-gate` in your own terminal, then run `zn-gate check` again
  ```

  The copy of zn-gate that is running does not block the file, so no setup can work until zn-gate is installed again.

### Claude Code plugin

- **The plugin is turned off.**

  ```text
  the zn-gate plugin is turned off in your Claude Code settings
  turn it on: run `claude plugin enable zn-gate@usezn` in your own terminal
  ```

- **The plugin is not where Claude Code installs plugins, or its hooks file does not have the hook the plugin ships.**

  ```text
  the zn-gate plugin listed in installed_plugins.json is in <folder>, which is not inside the folder where Claude Code installs plugins (<config folder>/plugins), so zn-gate check does not run it
  the zn-gate plugin listed in installed_plugins.json is in <folder>, inside this project (<project>), so zn-gate check does not run it
  the zn-gate plugin has no hook manifest zn-gate check can read (<plugin folder>/hooks/hooks.json), so nothing shows that Claude Code runs a zn check before tool calls
  the zn-gate plugin has no PreToolUse hook in <plugin folder>/hooks/hooks.json, so Claude Code runs no zn check before tool calls
  the PreToolUse hook of the zn-gate plugin in <plugin folder>/hooks/hooks.json runs in the background (async), where Claude Code does not wait for its answer, so Claude Code runs no zn check before tool calls
  the PreToolUse hook of the zn-gate plugin in <plugin folder>/hooks/hooks.json runs `<command>`, which is not the hook the zn-gate plugin ships (`/bin/sh "${CLAUDE_PLUGIN_ROOT}/scripts/zn-node.sh" PreToolUse hook claude-code`), so Claude Code runs no zn check before tool calls
  the PreToolUse hook of the zn-gate plugin in <plugin folder>/hooks/hooks.json does not have "onFailure": "block", so Claude Code runs a call unchecked when the hook cannot run
  install the plugin again: run `claude plugin uninstall zn-gate@usezn`, then `claude plugin install zn-gate@usezn`, in your own terminal, then run `zn-gate check` again
  ```

  `installed_plugins.json` can name any folder, so `zn-gate check` starts nothing from the plugin until it knows the plugin is real: its folder must be inside `plugins` under your Claude Code configuration folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`), or inside `CLAUDE_CODE_PLUGIN_CACHE_DIR` when that is set, and not inside the project you run the check in. Its `hooks/hooks.json` must have the PreToolUse hook the plugin ships, exactly: a "command" hook whose command is `/bin/sh "${CLAUDE_PLUGIN_ROOT}/scripts/zn-node.sh" PreToolUse hook claude-code`, with `"shell": "bash"` and `"onFailure": "block"`, not turned off, not run in the background, and with a matcher that covers reading files. Any other command counts as no zn check, even one that runs another script of the plugin, because it may answer nothing and Claude Code would then run the call. The other forms of the PreToolUse line say that the hook is turned off, is not a "command" hook, does not ask for bash, or has a matcher that does not cover Read.

  The live test then runs that command the way Claude Code runs it: `/bin/sh` with the plugin's `scripts/zn-node.sh` and `PreToolUse hook claude-code` (on Windows, Git Bash runs the command line, as Claude Code does), with `CLAUDE_PLUGIN_ROOT` set to the plugin folder, `CLAUDE_PROJECT_DIR` set to the project you run the check in (the root of its git repository when there is one, also from a subfolder), your `PATH`, and the hook's timeout (at most 15 seconds). The plugin counts as protected only when that command blocks the `.env` file and allows the ordinary file. A command that answers nothing (exit 0) or cannot start is reported as **NOT protected**. On Windows without Git Bash, the line says so and suggests Git for Windows or zn's own hooks. Before that, zn-gate also runs the plugin's own start-up check (`/bin/sh` with the same script and `SessionStart check claude-code`) only to show its message, for example about a Node.js the plugin does not support; it never makes the plugin count as protected.

- **Windows: Git Bash was not found.**

  ```text
  Git Bash was not found, and Claude Code runs the hooks of the zn-gate plugin with it on Windows ("shell": "bash"), so the hook cannot start
  install Git for Windows (or set CLAUDE_CODE_GIT_BASH_PATH to its bash.exe), or use zn's hooks instead: run `npm install -g zn-gate`, then `zn hooks install claude-code`, then `claude plugin disable zn-gate@usezn`, all in your own terminal, then run `zn-gate check` again
  ```

  zn-gate looks for Git Bash the way Claude Code is set up: `CLAUDE_CODE_GIT_BASH_PATH`, else the `bin\bash.exe` next to `git` on your `PATH`, else `bash` or `sh` on your `PATH`.

- **The plugin needs a newer Node.js.**

  ```text
  the zn-gate plugin needs Node.js 20.19 or later (you have <version>)
  the zn-gate plugin needs Node.js 20.19 or later (Claude Code will run the hooks of the plugin with Node.js <version> (from <path>); zn-gate itself runs on Node.js <version>)
  the zn-gate plugin could not be checked: zn-gate could not find or run the `node` that Claude Code will start the hooks of the plugin with (the first one on your PATH)
  ```

  Node.js 18 and 19, 20 before 20.19 and 21 before 21.7 are too old for the plugin, which then refuses to start. Claude Code starts the plugin's hooks with the first `node` on its `PATH` that the plugin trusts, which can be a different Node.js from the one that runs zn-gate. zn-gate check asks that `node` for its version with the plugin's own rule: a `node` in the folder you run the check in, its project (git repository) or a `node_modules` folder, or one that links there, is never started (your home folder never counts as the project, so a Node.js from nvm or volta does); with no other `node`, the version is reported as unknown. The repair is one of two things:

  ```text
  update Node.js to 20.19 or later (the current LTS from nodejs.org), and make it the first `node` on your PATH, or use zn's hooks instead: run `npm install -g zn-gate`, then `zn hooks install claude-code`, and after that turn the plugin off with `claude plugin disable zn-gate@usezn`, all in your own terminal
  make sure `node --version` works in a new terminal and shows 20.19 or later, or use zn's hooks instead: run `npm install -g zn-gate`, then `zn hooks install claude-code`, and after that turn the plugin off with `claude plugin disable zn-gate@usezn`, all in your own terminal
  ```

  The second form is for a `node` that zn-gate could not run at all. More in [Troubleshooting](troubleshooting.md#11-the-claude-code-plugin-rejects-every-call-or-its-mcp-servers-show-failed-to-connect).

- **The plugin does not work, and zn's own hooks sit next to it.**

  ```text
  the zn-gate plugin does not work here (<reason>), while the hooks of `zn hooks install claude-code` next to it do
  turn the plugin off, which keeps those hooks: run `claude plugin disable zn-gate@usezn` in your own terminal, then run `zn-gate check` again
  ```

  If those hooks do not work either, the line says so and the repair has two steps, in this order, so your agent is never left with less protection than before:

  ```text
  the zn-gate plugin does not work here (<reason>), and the hooks of `zn hooks install claude-code` next to it do not work either (<reason>)
  first repair the hooks: run `npm install -g zn-gate`, then `zn hooks install claude-code`; after that, turn the plugin off with `claude plugin disable zn-gate@usezn`; all in your own terminal, then run `zn-gate check` again
  ```

- **Both the plugin and the hooks are installed.**

  ```text
  the zn-gate plugin and the hooks of `zn hooks install claude-code` are both set up, so both run, and a broken one can block every prompt
  remove the second set: run `zn hooks uninstall claude-code` in your own terminal
  ```

### Cursor plugin

- **A zn-gate plugin for Cursor is installed.**

  ```text
  the zn-gate plugin for Cursor is installed (<plugin folder>), and zn-gate no longer supports it: its hooks start `node` by name, so a PATH entry that points into a project can run a program of that project in place of zn
  run `zn hooks install cursor` in your own terminal, then remove the zn-gate plugin in Cursor (Customize, in the sidebar), then run `zn-gate check` again
  ```

  zn-gate looks for the plugin under `~/.cursor/plugins` (Cursor keeps plugins you add by hand in `~/.cursor/plugins/local`): a folder counts when its `.cursor-plugin/plugin.json` is named `zn-gate` and points to github.com/usezn/zn. Other plugins there are ignored. Only that file is read; nothing of the plugin is run. The plugin is reported even when the hooks of `zn hooks install cursor` are installed too, because Cursor still runs its hooks:

  ```text
  the zn-gate plugin for Cursor is installed (<plugin folder>), and zn-gate no longer supports it: ..., while the zn hooks next to it (<hooks file>) work
  remove the zn-gate plugin in Cursor (Customize, in the sidebar), then run `zn-gate check` again
  ```

  If those hooks do not work either, the line says so (`..., and the zn hooks next to it do not work either (<reason>)`), and the repair is to fix the hooks first, then remove the plugin.

### A setting turns the hooks off

For these reasons, zn is installed correctly, but a setting stops your agent from running any hook. Your agent does not tell you. The repair for all of them is to change the setting the line names, then run `zn-gate check` again. If the line names an organization policy file, send the line to your administrator.

- **Claude Code.** The repair is always the same line, and the reason is one of the others:

  ```text
  change that Claude Code setting as it says, then run `zn-gate check` again
  <file> turns off all hooks (disableAllHooks), so zn's hooks do not run. Claude Code does not show this. Ask your administrator to add zn to the managed settings.
  <file> runs only the hooks in its managed settings (allowManagedHooksOnly), so the zn hooks you install do not run. Claude Code does not show this. Ask your administrator to add zn to the managed settings.
  <file> sets disableAllHooks, so no hooks you install run, zn's included. Remove that setting to turn them on.
  could not read the Claude Code managed settings <file> (<error>), so zn cannot tell whether they turn off its hooks.
  The project settings <file> set disableAllHooks, so no hooks run in this project, zn's included. Check who added that setting; remove it to turn the hooks on.
  could not read the project's Claude Code settings <file> (<error>), so zn cannot tell whether they turn off its hooks.
  ```

  The first two start with `Your organization's Claude Code policy (<file>)`. The last one means zn-gate found a policy file it could not read. It cannot tell whether that file turns hooks off, so it does not call your agent protected. Fix the file or its permissions, or ask your administrator.

- **Codex CLI.** The repair is always the same line, and the reason is one of the others:

  ```text
  change that Codex setting as it says, then run `zn-gate check` again
  Your organization's Codex requirements (<file>) turn hooks off ([features] hooks = false), so zn's hooks do not run. Codex does not show this. Ask your administrator to allow zn's hooks.
  Your organization's Codex requirements (<file>) run only the hooks they manage (allow_managed_hooks_only), so the zn hooks you install do not run. Codex does not show this. Ask your administrator to allow zn's hooks.
  Your organization's Codex managed configuration (<file>) turns hooks off ([features] hooks = false) at every start, so zn's hooks do not run. Codex does not show this. Ask your administrator to allow zn's hooks.
  <file> turns hooks off ([features] hooks = false), so no hooks you install run, zn's included. Remove that line, or set it to true, to turn them on.
  ```

  The last one is your own `config.toml`: delete the line or set it to `true`. For the other three, ask your administrator.

- **A Codex file that zn-gate could not read** is not a NOT protected line. zn-gate does not know that the file turns hooks off, so it adds a note under an **OK** line instead:

  ```text
  could not read the Codex requirements <file> (<error>), so zn cannot tell whether they turn off its hooks.
  could not read the Codex managed configuration <file> (<error>).
  ```

  Check that the file exists and that your user can read it, then run the check again.

- **Codex hooks need your approval.** Every **OK** line for Codex CLI carries this note:

  ```text
  Codex asks you to approve new hooks with /hooks before it runs them; an OK here does not prove that Codex runs the hook until you have approved it
  ```

  Open Codex, type `/hooks` and approve zn's hooks. The check cannot see that step, and it does not change the exit code.

- **Cursor.** Cursor runs the hooks of every source (enterprise, team, project and user) and merges their replies, so an enterprise `hooks.json` never turns off the zn hooks you install. These lines are about that file (the notes under an **OK** line say the same):

  ```text
  The Cursor enterprise hooks <file> do not include zn's hook. They do not turn off the zn hooks you install: Cursor runs the hooks of every source and merges their replies, enterprise first. Run `zn team managed-config --agent cursor` to see what an administrator can add so zn fails closed.
  The Cursor enterprise hooks <file> have no zn hook with "failClosed": true under hooks.<event>, so if zn's hook crashes or times out Cursor lets the file read or prompt through. Ask your administrator to add it.
  ```

  The first one only tells you what the file does: nothing to repair. For the second one, send the line to your administrator, who adds `"failClosed": true` to zn's hook for that event.

### The Codex hook is set up wrongly

- **The hook runs in the background.**

  ```text
  zn's <event> hook runs in the background (async) in <file>, and a background hook cannot block anything, so zn does not protect Codex
  remove `async` from zn's hooks in that file, or run `zn hooks install codex` again, then run `zn-gate check` again
  ```

  A hook marked `async` in `hooks.json` or `config.toml` runs in the background, so Codex does not wait for its answer and it cannot stop the call.

- **zn cannot read Codex's `config.toml`.**

  ```text
  zn could not read <file>, so it cannot confirm that Codex runs zn's hooks (protection is not confirmed)
  fix or remove that file so it is valid TOML that zn can read (or, if it is a folder or unreadable, make it a readable file), then run `zn-gate check` again
  ```

  The file is there but is not valid TOML 1.0, or it cannot be read. zn cannot tell whether it switches a hook off or runs it in the background, so it does not report Codex as protected until the file is fixed. A missing file is normal and is not reported.

- **The hook is switched off.**

  ```text
  zn's <event> hook is switched off in <file> ([hooks.state] enabled = false), so Codex skips it and zn does not protect Codex
  delete that [hooks.state] entry, or turn zn's hook back on in `/hooks` in Codex, then run `zn-gate check` again
  ```

  An `enabled = false` entry under `[hooks.state]` in `config.toml` makes Codex skip the hook without a message.

- **Another hook runs next to zn's.**

  ```text
  another hook runs before Codex calls (<event> in <file>); it can change a call after zn has checked it, so zn cannot fully protect Codex
  review that hook and remove it if you do not need it, or have your administrator manage hooks with `allow_managed_hooks_only`, then run `zn-gate check` again
  ```

  Codex runs every hook for an event at the same time, each with the original call. Another tool's hook can change the call after zn has checked it, or answer an approval prompt, and zn cannot see what it does. See [compat](compat.md) for the details.

### ZCode settings switch the hook off

- **Hooks are turned off.**

  ```text
  "hooks.enabled" is false in <file>, so ZCode runs none of the hooks in that file, zn's included
  "hooks.enabled" is not set in <file>, so ZCode runs none of the hooks in that file, zn's included
  run `zn hooks install zcode` in your own terminal (it turns the hooks back on), then run `zn-gate check` again
  ```

  ZCode runs no hook from `~/.zcode/cli/config.json` unless `hooks.enabled` is `true`, and ZCode's documentation does not say which value is the default. The hooks of a ZCode plugin keep running when it is off, but zn's are not a plugin. Start a new ZCode session after the fix: a running session keeps the hooks it started with.

- **The zn-gate ZCode plugin is turned off, and nothing else of zn runs.**

  ```text
  the zn-gate plugin is turned off in ZCode, and the hooks of `zn hooks install zcode` are not installed, so nothing of zn protects ZCode
  the zn-gate plugin is turned off in ZCode, and "hooks.enabled" is false in <file>, so ZCode runs none of the hooks of `zn hooks install zcode` either and nothing of zn protects ZCode
  plugins are turned off in ZCode ("plugins.enabled" is false in <file>), so the zn-gate plugin does not run and no other zn hook protects ZCode
  turn the plugin on in ZCode (Settings, Plugins), or run `zn hooks install zcode` in your own terminal, then run `zn-gate check` again
  ```

  The plugin keeps protecting ZCode when `hooks.enabled` is off, but only while it is on. ZCode records the plugin's switch in `~/.zcode/cli/config.json` (`plugins.enabledPlugins`), and `plugins.enabled` turns every plugin off. With the plugin on and `zn hooks install zcode` as well, `zn-gate check` reports a note, not a problem: ZCode does not remove duplicate hooks, so every call is checked twice. Keep one of them.

- **One of zn's hooks is turned off.**

  ```text
  zn's <event> hook has "enabled": false in <file>, so ZCode skips it
  ```

  ZCode skips an entry with `"enabled": false` without a message. Run `zn hooks install zcode` again, or set it back to `true`, then run `zn-gate check` again.

- **One of zn's hooks runs in the background.**

  ```text
  zn's <event> hook runs in the background (async) in <file>, and a background hook cannot block anything
  ```

  A hook marked `async` runs beside the tool call and cannot stop it. Remove `"async": true` from zn's entry, or run `zn hooks install zcode` again.

- **ZCode's MCP support is off.** This is a note under an **OK** line, not a NOT protected line: `"features.mcp"` is false in <file>. We read that setting as "ZCode does not start zn's `secrets` MCP server", but we did not test what it does in the ZCode desktop app. The hooks still work.

- **A Codex hooks file is too large to check.**

  ```text
  zn could not check <file> for another hook that runs before Codex calls: the file is larger than 256 KB, so zn did not read it
  make that file smaller, or move its hooks out of it, then run `zn-gate check` again
  ```

  zn reads at most 256 KB of `hooks.json` or `config.toml`. A larger file is reported instead of skipped, so that it cannot hide another tool's hook.

### Gemini CLI settings switch the hook off

- **Hooks are turned off, or zn's hook is on the disabled list.**

  ```text
  <label> (<file>) turn all hooks off (hooksConfig.enabled is false), so zn's hook does not run. Set it to true to turn hooks on.
  <label> (<file>) list zn's hook in hooksConfig.disabled (for example after `/hooks disable`), so it does not run. Remove it from that list, or run `/hooks enable zn-gate` in Gemini CLI.
  change that Gemini CLI setting as it says, then run `zn-gate check` again
  ```

  `<label>` is your Gemini CLI settings, this folder's Gemini CLI settings or the system Gemini CLI settings. With `hooksConfig.enabled` set to `false`, Gemini CLI runs no hooks at all. A name in `hooksConfig.disabled` skips just that hook. Edit the file as the line says, then run the check again.

- **A Gemini CLI settings file that zn-gate could not read** is not a NOT protected line. It adds a note under an **OK** line instead:

  ```text
  could not read <file> (invalid JSON), so zn cannot tell whether it turns off its hooks.
  could not read <file> (<error>), so zn cannot tell whether it turns off its hooks.
  ```

  Fix the JSON or the file permissions, then run the check again.

### Copilot CLI settings switch the hooks off

- **zn's hooks file is switched off.**

  ```text
  zn's hooks file has "disableAllHooks" turned on, so Copilot skips it
  run `zn hooks install copilot` in your own terminal (it turns the hooks back on)
  ```

  Copilot CLI skips a hooks file that sets `disableAllHooks` to `true`, and says nothing. Running the install command again turns the hooks back on.

- **This folder's Copilot settings switch the hooks off.**

  ```text
  the Copilot settings of this folder (<file>) have "disableAllHooks" turned on, so Copilot runs no hook of yours here (only machine policy hooks)
  remove "disableAllHooks" from that file, then run `zn-gate check` again
  ```

  `<file>` is `.github/copilot/settings.json` or `.github/copilot/settings.local.json` in the folder where you ran the check. Remove the setting, or ask whoever owns the repository.

- **A note about your own Copilot settings.** It appears under an **OK** line, not as NOT protected:

  ```text
  your Copilot user settings have "disableAllHooks" turned on; the docs do not say whether that skips hook files, so check that zn still runs
  ```

  Your own Copilot settings file sets `disableAllHooks` to `true`. GitHub's documentation does not say whether that also skips hook files, so zn-gate cannot tell. If you did not set it on purpose, remove the line from that file, then run `zn-gate check` again.

- **A warning when you install.** `zn hooks install copilot` prints this when zn's own hooks file had `disableAllHooks` turned on:

  ```text
  "disableAllHooks" was true in this file and was removed: it switched every hook of the file off.
  ```

  The install turned your protection back on. Nothing else to do. The other messages zn-gate prints are explained in [Troubleshooting](troubleshooting.md#block-and-warn-reasons-by-family).

### zn-gate could not finish the check

```text
zn could not read its setup: <error>
zn could not check it: <error>
```

Something unexpected stopped the check for that agent, and the line gives the error. Nothing was changed. Run `npx -y zn-gate check` again; if it repeats, ask in [Discussions](https://github.com/usezn/zn/discussions) and include the line, without any secret.

### Programs that come from the project are skipped

zn starts a few programs by name (`node`, `git`, `sh`, your agent). It never starts one that sits in your project, so a repository cannot slip in its own copy. A folder on your `PATH` is skipped when it is inside the folder zn runs in, inside a git repository around it, inside the folder your agent names as the project, or inside a `node_modules` folder. Three cases need a word:

- **Your home folder is a git repository (dotfiles).** That repository is not taken as your project: your tools live in your home (nvm, volta, asdf, `~/.local/bin`, a global npm folder) and stay usable. A project inside your home without its own git is found as below, by its project file.
- **A project without git.** zn uses the project your agent names. If none is named, it uses the nearest folder above the current one that holds a project file (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Gemfile`, `pom.xml`, `composer.json`, `CLAUDE.md` or `AGENTS.md`), looking up to 8 levels. A project with none of these is only known by the folder zn runs in, so a `bin/` folder beside it is not skipped.
- **A repository inside another repository.** The repositories around it count too, up to 8 levels above the nearest one. A repository that contains your home folder does not.

## Reading the Active Engine line

`zn-gate check` tests your agents and does not print an engine line. The **Active Engine** line comes from `zn-gate status`, which tells you whether zn decides only on your machine or also uses the optional cloud check. In a clean setup it reads:

```text
[+]  zn-gate Status:
  Package Version : 1.15.0
  Rules Version   : 2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)
  Active Engine   : Local rules only
  Endpoint        : None (nothing leaves this machine)
  API key         : Not set
  Leaves machine  : Nothing
```

The line has two values:

| You see | What it means |
| --- | --- |
| `Local rules only` | zn decides with its built-in rules on your machine. `Endpoint` says `None (nothing leaves this machine)` and `Leaves machine` says `Nothing`. This is the default. |
| `Local rules + cloud for analyze_prompt (ZN_CLOUD=1)` | The optional cloud check is on, either because you set `ZN_CLOUD=1` together with an API key or because you ran `zn-gate connect`. `Endpoint` shows where the text goes, and `Leaves machine` says `analyze_prompt text only, secrets redacted locally first`. |

In cloud mode the same command prints:

```text
  Active Engine   : Local rules + cloud for analyze_prompt (ZN_CLOUD=1)
  Endpoint        : https://api.usezn.com/v30/analyze
  API key         : Set (ZN_API_KEY)
  Leaves machine  : analyze_prompt text only, secrets redacted locally first
```

Two cases keep the engine local even though a key exists:

- A key in `ZN_API_KEY` without `ZN_CLOUD=1` stays local. `API key` then reads `Set (ZN_API_KEY) (unused: cloud requires ZN_CLOUD=1)`.
- `ZN_LOCAL_ONLY=true` (or `--local-only`) always wins over `ZN_CLOUD=1` and over a saved connection.

`zn-gate status` only reads files: nothing is run, changed or sent. See [Local checks and API data](local-checks-and-api-data.md) for what the cloud check sends, and the [`status` section of the CLI reference](cli.md#status) for the full output.

## If something fails

- **`npx: command not found`**: install the LTS version of [Node.js](https://nodejs.org/), open a new terminal and run the command again.
- **A line starts with `-`**: zn is not set up for that agent. Run `npx -y zn-gate init`. It shows each step and asks before it runs one. If the line says *not found on this machine*, that agent is not installed and `init` does nothing for it.
- **A line says NOT protected**: read the line. It says what to run. If the Node.js your hook used was removed, run `npm install -g zn-gate`, then `zn hooks install <agent>`.
- **Still not sure**: re-run `npx -y zn-gate check`, then ask in [Discussions](https://github.com/usezn/zn/discussions).

## If your agent needs a value from `.env`

zn blocks the file because it holds secret values. To let your agent use them without seeing them, move the values into zn's vault:

```bash
zn env shadow .env
```

The file keeps markers such as `__ZN_API_KEY__` instead of the values, and zn gives the real values, as environment variables, only to the commands you allow. See [Secrets](secrets.md).

## Related

- `zn-gate test` runs zn's built-in rule self-test (51 examples). It checks the rules, not your agent setup.
- `zn-gate status` shows the active detection engine and whether the optional cloud check is on, and whether a key was saved by `zn-gate connect` (never the key itself). Sharing of usage statistics is off by default and has its own status: `zn-gate stats share status`.
