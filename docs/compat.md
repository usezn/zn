# Agent compatibility

Last reviewed: 2026-11-26

## Tested in the last release

The table lists each agent zn-gate supports and what was checked for it in the latest release, 1.17.0 (published 2026-11-19): for example "Hook command only (no agent started)", or "not tested in this release". An agent version appears only when a run with the real agent is recorded. Gemini CLI is experimental.

| Agent | Agent version tested | Tested on | zn-gate version |
|---|---|---|---|
| Claude Code | Hook command only (no agent started) | 2026-11-19 | 1.17.0 |
| Codex CLI | Hook command only (no agent started) | 2026-11-19 | 1.17.0 |
| Cursor | Hook command only (no agent started) | 2026-11-19 | 1.17.0 |
| OpenCode | not tested in this release | - | - |
| Antigravity | not tested in this release | - | - |
| ZCode desktop app | not tested in this release | - | - |
| GitHub Copilot (CLI experimental, VS Code not tested) | not tested in this release | - | - |
| Gemini CLI (experimental) | not tested in this release | - | - |

For Claude Code, Codex CLI and Cursor, the 1.17.0 clean-install release check installed zn's hooks on a clean Linux machine and piped blocked event payloads to the installed hook commands on stdin. No agent is started in that check, so the agent version column says "Hook command only" until a run with the real agent is recorded. End-to-end runs with the real agent CLIs are in [`bench/e2e/`](../bench/e2e/).

## Runtime versions

The minimum runtime each package declares:

| Package | Runtime | Minimum version | Declared in |
|---|---|---|---|
| zn-gate (npm) | Node.js | 18 | `engines.node` in [`packages/zn-gate/package.json`](../packages/zn-gate/package.json) |
| zn-gate (PyPI) | Python | 3.10 | `requires-python` in [`packages/zn-gate-py/pyproject.toml`](../packages/zn-gate-py/pyproject.toml) |

## Limits at a glance

- An event zn cannot read is refused, except the Codex `Stop` event, which is never blocked.
- The unlocked vault answers any program of your user, so lock it when you do not need it.
- Approved scripts, and every program on macOS and Windows, are started by path right after zn's last check.

Details for each: [Limits that apply to every agent](#limits-that-apply-to-every-agent).

What the scrubber and broker can do in each agent. zn-gate is not a sandbox: what it covers
depends on what each agent's hooks can see and block; formats were checked against each agent's official
documentation on 2026-10-11 (Cursor again on 2026-10-17). End-to-end evidence is in [`bench/e2e/`](../bench/e2e/).
Terms such as hook, matcher and scrubber are explained in the [glossary](glossary.md).

**What has been tested.**

The agent versions named here are kept in one file, [`packages/zn-gate/lib/agents/tested-versions.json`](../packages/zn-gate/lib/agents/tested-versions.json). `zn-gate check` reads it to show the version of each agent on your machine next to the version zn was last tested with, and a test fails when this page and that file disagree.

- **ZCode desktop app 3.16.3:** tested end to end in the app on Linux. On Linux and Windows it was also tested through the agent runtime that ships with the app (details: [ZCode page](editors/zcode.md)).
- **Antigravity:** tested end to end with the official `agy` CLI 1.4.7 on Linux. 13 of the 15 scenarios gave a result and none failed. The model refused to delete the home folder, so that check was run on the installed hook directly; another plugin's hook did not always run next to zn's, while zn's hook always ran and its deny always applied.
- **Claude Code, Codex CLI and OpenCode:** end-to-end runs with the agent itself, with 0 secret values sent to the model provider (see the table below). Codex CLI 0.163.0 and OpenCode 1.19.3 also ran end to end on Windows Server 2022.
- **Gemini CLI 0.64.0 and GitHub Copilot CLI 1.0.98:** end-to-end runs against a scripted model provider, with 0 secret values sent. On Windows Server 2022 (PowerShell 5.1) the Gemini CLI hooks were verified to block reads of `.env` files.
- **GitHub Copilot in VS Code:** documented, not tested in the app. VS Code's documentation says VS Code, the GitHub Copilot app and Copilot CLI share one hook harness and format, and lists the two folders zn writes to; the end-to-end run above is with Copilot CLI, not inside VS Code (details in the Copilot entry below and on the [VS Code page](editors/vscode.md)).
- **Cursor:** no end-to-end run, because Cursor has no CLI with hooks to drive. On Windows Server 2022 (PowerShell 5.1) its hooks were verified to block reads of `.env` files, and the install steps (install, hook install, check, uninstall) also ran end to end there (27 November 2026); the Cursor app itself has not been tested.
- **Clean install and Windows smoke test:** a clean install on Linux ran the hooks of Claude Code, Codex CLI and Cursor. A smoke test on Windows, as an administrator and as a standard user, ran the hooks of all eight agents.
- **OpenCode 2.x:** not covered. OpenCode 2.x does not run plugins written for 1.x, and zn-gate's OpenCode plugin is one of them: in our run on OpenCode 2.6.1 (17 December 2026) OpenCode refused to load it and the fake secret values reached the model provider. The tested version stays 1.19.3. See [OpenCode](editors/opencode.md#opencode-2x).
- **Desktop apps:** the Claude desktop app, the Cursor app, the Antigravity app and IDE, and the OpenCode desktop app have not been tested end to end yet. Anthropic's documentation says the Claude desktop app uses the same hooks as the Claude Code CLI, and Google's documentation lists the same hook files for the Antigravity app, IDE and CLI, so the hooks zn installs apply there too.

ZCode desktop app: its hooks live in the user file the app documents (`~/.zcode/cli/config.json`, Settings -> Hooks). zn follows the hook behaviour described in the official ZCode documentation. Tested end to end on the official ZCode desktop app 3.16.3 on Linux x64 (October 2026): with zn installed, Settings -> Hooks lists zn's hooks, and in a real task zn blocked reading `.env` and `~/.aws/credentials` while ordinary commands and reads ran; the same checks also passed headless with the agent the app ships. The same checks also passed on Windows x64 (Windows Server 2022, same app version, October 2026), for an administrator and for a standard user: they ran through the agent the app ships, with zn's hooks set in the app's user config file as on Linux; the Windows app window itself was not driven. macOS was not tested.

| | Claude Code | Codex CLI | Cursor (IDE) | OpenCode | Antigravity | ZCode desktop app |
|---|---|---|---|---|---|---|
| Install | `zn hooks install claude-code` | `zn hooks install codex`, then trust in `/hooks` | `zn hooks install cursor` | `zn hooks install opencode` | `zn hooks install antigravity` | `zn hooks install zcode` |
| Mechanism | Hooks (`settings.json`) | Hooks (`hooks.json`) | Hooks (`hooks.json`) | Plugin (`plugins/zn-gate.js`) | Hooks (`hooks.json`) | Hooks (`~/.zcode/cli/config.json`) |
| Block reads of `.env` with values, credential files, `~/.zn` | Yes (Read, Grep, LSP, shell) | Yes (shell, `apply_patch` into `~/.zn`) | Yes (file reads, shell) | Yes (all tools) | Yes, by path (file tools and shell), once the hooks are installed | Yes (Read, Grep, shell, and any other tool that names a file) |
| Block writes to `~/.zn` and to the agents' hook and plugin configuration | Yes (Write, Edit, shell) | Yes (`apply_patch`, checked file by file; shell) | **Best effort**: Write, Delete and Grep through `preToolUse`; shell through `beforeShellExecution` | Yes (write, edit, `apply_patch`, shell) | **Best effort**: the agent cannot edit the hook files and Antigravity's CLI settings file (three files); Antigravity's MCP configuration is not protected | **Best effort**: Write, Edit and shell are checked, `~/.zcode/cli/config.json` included; ZCode's plugin and project settings are not protected |
| Scrub tool output before the model sees it | **Yes, every tool** (Bash, PowerShell, Read, Grep, LSP, WebFetch, MCP, MCP resources; Monitor through a streaming filter) | **Yes, lossy**: the result is replaced by its scrubbed text (Codex has no field that rewrites a result: `updatedMCPToolOutput` is listed as not supported; checked 2026-10-17) | **MCP output only**; shell and file output cannot be rewritten | **Yes, every tool** (and the TUI preview) | **No**: Antigravity hooks cannot rewrite what a tool returns | **No**: ZCode hooks can only add a note after a tool ran; zn adds a notice when an output holds a secret |
| Block a pasted secret in the prompt | Yes | Yes | Yes | Yes (OpenCode shows it as an error) | No | Yes (blocked; ZCode does not let a hook rewrite a prompt) |
| Check MCP tool calls before they run | **Yes** (matcher `^mcp__.*`): a secret value or `__ZN_` marker in the arguments is blocked, and personal data (email, phone, IBAN, card, national ID) asks you first | Secrets and markers: yes (blocked). Personal data: blocked too, because Codex hooks cannot ask: the reason says what was held back and that you can run it yourself | Secrets and markers: yes (blocked). Personal data: blocked too (Cursor does not enforce a hook's ask for MCP calls, so zn blocks the call instead of leaving it silent) | No | Secrets and markers: yes (blocked). Personal data: zn asks you first. Paths in the arguments also get the read and write checks. MCP calls are recognized by a tool name that starts with `mcp` (Antigravity does not document MCP tool names) | Secrets and markers: yes (blocked). Personal data: zn asks you first (when nobody can answer a permission prompt, the question ends as a block; not tested in the desktop app). Paths in the arguments also get the read and write checks. MCP tools are named `mcp__<server>__<tool>` (measured on the ZCode desktop app 3.16.3) |
| Settings that turn zn's hooks off with no sign in the agent | `disableAllHooks` (yours or your organization's), and `allowManagedHooksOnly` in managed settings. `zn-gate check` and `zn hooks install` say so | `[features] hooks = false` (in your organization's `requirements.toml` or `managed_config.toml`, or in your `config.toml`), and `allow_managed_hooks_only` in `requirements.toml`. `zn-gate check` and `zn hooks install` say so | None in Cursor's documentation (checked 2026-10-17) | None in OpenCode's documentation (checked 2026-10-17) | `"enabled": false` on a hook (Antigravity: "Set to `false` to disable the hook without removing it"), in your hooks file or in a project's `.agents/hooks.json`. `zn-gate check` reports zn's hook as not protected when it is turned off, and `zn hooks install antigravity` turns it back on. Antigravity documents no organization setting that turns hooks off (checked 2026-10-23) | `"hooks.enabled": false` in `~/.zcode/cli/config.json` (zn turns it on at install), `"enabled": false` on one of zn's entries, or an entry that runs in the background. Hooks in a project are ignored by ZCode. `zn-gate check` reports each of these as not protected |
| If the zn hook cannot run (missing `node`, crash, timeout) | Errors inside zn deny the call or withhold the output. If the hook cannot start (for example the Node.js it was installed with is gone, exit 127), Claude Code treats it as a non-blocking error and runs the call, so `zn hooks install claude-code` writes a small launcher script (`~/.zn/hooks/zn-hook-claude-code.sh`, run by `sh`, or Git Bash on Windows) as the hook command. It runs the Node.js and the zn-gate runner it was installed with, but only while the runner still has the SHA-256 recorded at install time (an edited or replaced runner is blocked, with a message to run `zn hooks install` again; `npm update -g zn-gate` refreshes the launcher by itself, except with `--ignore-scripts`). It never runs a `zn` found on your PATH instead. Else it needs no Node.js to block: it exits 2 with the reason on `PreToolUse`, `UserPromptSubmit` and `UserPromptExpansion`, and on `PostToolUse` (the tool already ran) only warns you in the session. If the hook after a tool fails, that output reaches the model unscrubbed (Claude Code cannot hold back the output of a tool that already ran). The hooks also carry `onFailure: "block"` (Claude Code 2.1.295 and later). A hook that starts and then fails (any exit code other than 0 or 2) is blocked the same way. `zn-gate check` reports a launcher whose Node.js is gone. Hooks installed by an older zn-gate keep the plain command until you run `zn hooks install claude-code` again. `zn-gate status` warns when it finds such a hook and names the command. The zn-gate plugin starts its hooks with the first `node` in an absolute entry of the PATH of Claude Code outside the project (relative entries, and entries whose real path is in the project folder, its git work tree or a `node_modules` folder, are skipped; the hooks run through `/bin/sh`, which on Windows is Git Bash); its `PreToolUse`, `UserPromptSubmit` and `UserPromptExpansion` hooks carry `onFailure: "block"`, so without `node` they block too (Claude Code 2.1.295 and later, which the plugin needs anyway). The plugin's hooks ask for bash (`"shell": "bash"`), which on Windows is Git Bash; without it they cannot start, so those hooks block (not tested on Windows without Git Bash); use `zn hooks install claude-code` there instead of the plugin. The plugin does not skip `PATH` entries when the session runs in your home folder, nor entries in `/tmp` or other folders the agent can write outside the project. If the only Node.js is inside the project (a toolchain such as devbox or hermit, or `node_modules/.bin`), the plugin finds no Node.js and blocks: use `zn hooks install claude-code` instead | Codex blocks only on a deny or on exit code 2; any other failure is reported as a hook failure and the call runs. While Node.js runs, zn blocks for itself on `PreToolUse`, `PermissionRequest` and `UserPromptSubmit`: if a check takes too long (it answers 5 seconds before Codex's 30-second limit) or fails, zn denies the call or prompt and exits with code 2. When the hook cannot start, `zn hooks install codex` writes a small launcher script (`~/.zn/hooks/zn-hook-codex.sh`) as the hook command. It runs the Node.js and the zn-gate runner it was installed with, but only while the runner still has the SHA-256 recorded at install time (an edited or replaced runner is blocked, with a message to run `zn hooks install` again; `npm update -g zn-gate` refreshes the launcher by itself, except with `--ignore-scripts`). It never runs a `zn` found on your PATH instead (the inline PowerShell hook on Windows still does, and does not check the runner). Else it needs no Node.js to block: it exits 2 with the reason on `PreToolUse` and `UserPromptSubmit`, denies on `PermissionRequest`, and on the other events only warns you in the session. On Windows the same steps are written inline in `commandWindows` (run by hand only, not on a live Windows Codex). A hook that starts and then fails (any exit code other than 0 or 2) is blocked the same way. `zn-gate check` reports a launcher whose Node.js is gone. Hooks installed by an older zn-gate keep the plain command until you run `zn hooks install codex` again. `zn-gate status` warns when it finds such a hook and names the command. The zn-gate plugin's Codex hooks start through `/bin/sh scripts/zn-node.sh`, which uses a Node.js from an absolute `PATH` entry outside the project or a usual install folder only (never one in the project folder, its git work tree or a `node_modules` folder, also through a link), stops one that has not finished after 26 seconds, and, without one, blocks `PreToolUse` and `UserPromptSubmit` with exit code 2. On Windows the plugin does not run: its `commandWindows` only blocks those events and says to use `zn hooks install codex`. The plugin does not skip `PATH` entries when the session runs in your home folder, nor entries in `/tmp` or other folders the agent can write outside the project. If the only Node.js is inside the project (a toolchain such as devbox or hermit, or `node_modules/.bin`), the plugin finds no Node.js and blocks: use `zn hooks install codex` instead | Cursor treats a failing hook as fail-open ("Other exit codes - Hook failed, action proceeds"); `failClosed` blocks, and so does exit code 2. Reads and prompts are blocked (`failClosed`). `zn hooks install cursor` also writes a small launcher script (`~/.zn/hooks/zn-hook-cursor.sh`) as the hook command: it runs the Node.js and the zn-gate runner it was installed with, but only while the runner still has the SHA-256 recorded at install time (an edited or replaced runner is blocked, with a message to run `zn hooks install` again; `npm update -g zn-gate` refreshes the launcher by itself, except with `--ignore-scripts`). It never runs a `zn` found on your PATH instead (the inline PowerShell hook on Windows still does, and does not check the runner). Else it needs no Node.js to block: it exits 2 on shell commands, MCP calls, file reads, prompts and `preToolUse`, and after a tool has run only warns you. On Windows the same steps are written inline in each hook command, and there a block is the deny answer with exit code 0 (a nested PowerShell turns exit code 2 into 1). A hook that starts and then fails (any exit code other than 0 or 2) is blocked the same way. `zn-gate check` reports a launcher whose Node.js is gone. Hooks installed by an older zn-gate keep the plain command until you run `zn hooks install cursor` again. `zn-gate status` warns when it finds such a hook and names the command. zn-gate 1.14.0 no longer offers a plugin for Cursor: its hooks started `node` by name, so an absolute `PATH` entry that points into the project (its `node_modules/.bin`, a folder added by direnv) could run a `node` of the project's own in place of the real one, and Cursor has no hook setting that names the program by its full path on macOS and Linux and still works on Windows. If you added the zn-gate plugin in Cursor, remove it there (Customize) and run `zn hooks install cursor`: Cursor's documentation does not say what happens to an installed plugin that is no longer in its repository | Calls and messages are blocked | Antigravity's documentation says a hook that fails to start, exits non-zero, times out or prints invalid output is logged and ignored, so the call runs; in our tests (October 2026) the action was blocked, and we have not repeated them. `zn hooks install antigravity` writes a launcher script (`~/.zn/hooks/zn-hook-antigravity.sh`) that answers a deny with the repair step when the Node.js is gone, and a project install (`--project`) wraps `zn hook antigravity` the same way (`sh -c`, PowerShell on Windows), so a missing `zn` or `node` ends in that deny too. zn itself answers a deny when a check hangs or fails. Every one of these denials (a check that times out or crashes, an event zn cannot read, a launcher whose Node.js or runner is gone or was changed, a hook that failed) is the deny JSON on stdout with exit code 0, the form Antigravity's documentation asks of a safety gate. This is checked in tests on macOS and Linux (the runner, the launcher script and the project guard); the Windows PowerShell scripts are written to exit 0 in the same way, but our tests do not run them. If zn cannot write its answer to stdout at all (for example the agent closed the pipe), no deny can be sent: zn then exits non-zero, and by the documentation Antigravity may let the call run, because it has no other block that zn could use. A deny blocks only if Antigravity reads it. `zn-gate check` reports a launcher that cannot start | ZCode's documentation says exit code 2 blocks and that any other non-zero exit code fails the hook recoverably, without crashing the turn; it does not say what happens when a hook cannot start or times out. In our Windows tests (ZCode 3.16.3), a hook that ran past its timeout let the call run, so zn's hooks stop and block by themselves first. While Node.js runs, zn answers a deny with exit code 2 if a check takes too long (after 25 seconds; zn sets a 5-minute timeout on its hook entries) or fails. `zn hooks install zcode` writes a launcher script (`~/.zn/hooks/zn-hook-zcode.sh`; inline PowerShell on Windows) as the hook command. It has its own deadline of 2 minutes: a hook that has not finished by then is stopped and the call is blocked. If the Node.js it was installed with is gone, or the runner no longer has the SHA-256 recorded at install time, it exits 2 with the reason on `PreToolUse`, `PermissionRequest` and `UserPromptSubmit`, and on `PostToolUse` only warns, with a `systemMessage` answer and exit code 0 (the zn-gate plugin's script instead writes its warning as plain text on stderr, also with exit code 0; ZCode does not document whether it shows that text). A launcher ZCode itself cannot start (the file deleted or not executable) lets the call run. `zn-gate check` reports a launcher whose Node.js is gone |
| A `__ZN_<NAME>__` marker in a command's arguments | Refused: the value would show in the process list. The agent is told to use `zn run --secrets NAME -- …`, which gives the program the value as an environment variable | Same | Same | Same | Same | Same |
| Restore detected tokens into local commands and git-ignored files | Yes, shown in the confirmation dialog | No (tokens stay) | No (tokens stay) | No (tokens stay) | No (tokens stay) | No (tokens stay) |
| `secrets` MCP server | Yes (registered on install) | Yes (snippet printed) | Yes (snippet printed) | Yes (snippet printed) | Not installed by the hooks; you can add the MCP server (see the [Antigravity page](editors/antigravity.md)) | Yes (registered on install) |
| Windows | Yes, including the PowerShell tool (Claude Code 2.1.299 or later: before it, without Git for Windows, `PreToolUse` let calls through when it could not run) | The hook command was run by hand from PowerShell and from cmd.exe. The end-to-end run also passed on Windows Server 2022 with Codex 0.163.0 and PowerShell, 0 values sent to the provider ([evidence](../bench/e2e/windows/); one run, not in CI) | Hooks verified on Windows Server 2022 (PowerShell 5.1): they block reads of `.env` files. The Cursor app itself not yet tested | End-to-end run on Windows Server 2022 with OpenCode 1.19.3 ([evidence](../bench/e2e/windows/); one run, not in CI), 0 values sent to the provider. With PowerShell, OpenCode's default shell there, a command with a marker failed instead of running in that run (the wrapping was then written for bash only; the PowerShell wrapping added since is covered by unit tests but not re-run end to end); with Git Bash (`SHELL` set) it runs | Checked by hand on a real Windows machine with the Antigravity IDE and CLI (October 2026); no automated end-to-end run | The ZCode desktop app 3.16.3 installs and runs, and the end-to-end run with zn passed on Windows (through the agent the app ships, with hooks set in the app's user config file; the app window itself was not driven). The PowerShell launcher the install writes was run on Windows Server 2022 (Windows PowerShell 5.1, Node.js 22, as administrator and as a standard user): a hook that hangs is stopped at the deadline and blocked, and a normal answer passes through |
| End-to-end run, 0 values sent to the provider | **Yes** | **Yes** | Not run (no CLI with hooks to drive) | **Yes** | Run with `agy` 1.4.7 on Linux: 13 of 15 scenarios gave a result, none failed (see "What has been tested") | **Yes** on Linux and Windows (ZCode desktop app 3.16.3) |

Copilot CLI (experimental; VS Code and the GitHub Copilot app use the same hooks) is not one of the six supported agents, so, like Gemini CLI, it has no column in this table. Copilot CLI was run end to end; GitHub Copilot in VS Code reads the same hook file but was not tested in the app: what it covers, what it does not and what was tested are in the [GitHub Copilot notes](#why-the-differences) below and on the [VS Code page](editors/vscode.md).

On Linux (x64 and arm64), a user install for Claude Code and ZCode puts a small statically linked program, `~/.zn/hooks/zn-hook-launcher`, first in the hook, in the form that starts a program with no shell (`command` with `args` for Claude Code, a `process` hook for ZCode). It starts the launcher script with every dynamic loader variable removed. This was checked with a real Claude Code 2.1.331 on x86_64 Linux (the arm64 launcher is built but was not run with a real agent). Antigravity is detection only for now: the launcher can answer for it, but it is used only after a run with the real agent shows that the agent starts it directly, and its start with no shell was seen on Windows only. If `LD_TRACE_LOADED_OBJECTS` is set (any value), or `LD_DEBUG` (any value, not only `help`), `LD_DEBUG_OUTPUT` or a preload variable such as `LD_PRELOAD` is set to a value that is not empty, it answers the agent's deny instead, because those variables would stop or change the hook before zn could run (see the threat model). For Claude Code and ZCode, if this copy of zn-gate has no launcher for the machine, or it does not match its recorded SHA-256, the hook keeps the earlier form and the install says that this protection is missing. Antigravity, Codex CLI, Gemini CLI, GitHub Copilot CLI and Cursor, project installs and macOS and Windows are unchanged. Antigravity, Codex CLI, Gemini CLI and GitHub Copilot CLI are detection only: `zn audit` reports the variables as critical, the hook cannot refuse them, the call goes ahead. For Cursor it is not verified: its documentation says its permission hooks block output that is not valid JSON, which the loader's text is not, but no real Cursor was tested.

If the launcher script itself cannot start (it was deleted, it is no longer executable, or its folder cannot be read), no zn code runs, so the agent's own rules decide. Claude Code blocks the call, with its own message and none from zn, because the hooks carry `onFailure: "block"`. Codex, Gemini CLI and ZCode report a hook failure and run the call. Cursor runs shell commands, MCP calls and `preToolUse`, and blocks file reads and prompts (`failClosed`). Antigravity does not document it. `zn-gate check` reports a launcher it cannot read; run `zn hooks install <agent>` again to write it.

When a check runs out of time or fails, every agent gets the same next step: try again, and if it keeps happening, run `zn-gate check`. OpenCode: if the zn hook cannot start (for example the Node.js it was installed with is gone), the blocked call says so in plain words and gives the repair step (`zn-gate check`, then `zn hooks install opencode`).

The agents' plugin folders and plugin state count as hook configuration too: an installed plugin runs its hooks, so the agent can read these files but not write, delete or move them. That is `~/.claude/plugins/` (with `installed_plugins.json`; also under `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_PLUGIN_CACHE_DIR`), `~/.codex/plugins/` (also under `CODEX_HOME`), `~/.cursor/plugins/`, `~/.zcode/cli/plugins/`, Antigravity's `~/.gemini/config/plugins/`, `~/.gemini/antigravity-cli/plugins/`, `~/.gemini/config/config.json` and the `.agents/plugins/` folder at the root of a project. The folders `~/.zcode`, `~/.zcode/cli`, `~/.gemini`, `~/.gemini/config` and `~/.gemini/antigravity-cli` cannot be removed, moved or created as such; the other files in them stay writable. These folders are protected in your home folder (and under `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `CLAUDE_CODE_PLUGIN_CACHE_DIR`), not in a project: a project's own `.gemini/` or `.claude/plugins/` stays writable. They are also protected at their real place when the configuration folder or the plugin folder is a link to another folder (for example a `~/.claude` kept in a dotfiles folder). The same holds, as for `~/.zn`, when the home folder or the project is reached through a link, after a `cd` into the home folder, and when a variable that is not set, a command substitution or another user's `~name` comes in front of these paths.

Since 1.19.1 a settings file is also protected in three more ways of writing it: a redirection joined to its name (`cat <x>.claude/settings.json`), its name joined to an option (`sort -o.claude/settings.json x`), and a file copied, moved or linked into a settings folder under the name it has (`cp settings.json .gemini/`). Some commands that only leave such a folder out are refused too, with or without a space after the option: `zip -x.claude/*`, `tree -I.claude`, `git clean -e.claude`. What is not seen is listed in the [threat model](threat-model.md).

Tool output is checked within fixed limits so that the check always finishes before the agent's own hook
timeout: 8 MiB of plain text (about 5 MiB of a normal colored log, and about 1 MiB of text that has both
terminal color codes and JSON escapes) and 1,000 different secret values per output, and 32 MiB of the event read from
stdin, with a deadline of the agent's hook timeout minus 5 seconds. What zn cannot check in time is replaced
by a short notice ("output withheld because it is too large to check for secrets in time") and the agent is
told to ask for a smaller output (a line range, grep, head or tail). A structured result is checked down to 256
levels of nesting; whatever is nested deeper is replaced by a notice ("output withheld because it is nested too
deeply to check for secrets") and never passed on. Output that is mostly invisible characters
is shown without them, with its secrets redacted. See
[Failure behaviour](threat-model.md#failure-behaviour) for the details and the one known limit.

Nesting limits, by what is checked (all of them refuse or withhold, never pass the part they did not read):

| What | Limit | Beyond it |
|---|---|---|
| Tool call or event before the tool runs (Node.js hooks) | 64 levels of JSON | The call is blocked ("nested too deeply") |
| Arguments of a tool zn does not know (GitHub Copilot hooks) | 6 levels | The call is blocked |
| Tool output after the tool ran (Node.js hooks) | 256 levels | What is deeper is replaced by a notice |
| Tool arguments and results in the Python package (`zn_gate.guard`) | 10 levels (32 inside application objects that are not dicts, lists or data models) | The call or result is blocked (rule `size:nesting`) |

zn's two MCP servers (`zn mcp` and the `secrets` server) support MCP protocol versions `2025-11-25`,
`2025-06-18`, `2025-03-26` and `2024-11-05`. They answer initialize with the version the client asks for, or with
`2025-11-25` if the client asks for one they do not know (the client then decides). Tool annotations are sent from
`2025-03-26`, tool titles from `2025-06-18`, JSON-RPC batches are accepted only in `2025-03-26` (added there, removed in `2025-06-18`), and an unknown tool is error `-32602` from `2025-06-18` on (`-32601` before).
The MCP specification's versioning page lists `2026-07-28` as the current version (stateless, no `initialize`
request). zn's servers do not implement it yet. Tested on 2026-10-23 by sending `initialize` with
`protocolVersion` `2026-07-28` to both servers: they answer with `2025-11-25`, and `tools/list` works afterwards.
A `tools/list` request without a prior `initialize`, with or without the version in `_meta`, also lists the tools,
but the servers do not read that version. A client that accepts the `2025-11-25` answer connects. A client that
requires `2026-07-28` and gives up when the server answers with another version does not.
Last checked against real clients on 2026-11-12, on Linux with Node.js 22.20: Claude Code 2.1.322 (`claude mcp list`:
both connected), the official TypeScript MCP SDK client 1.32.2 (the v1 package `@modelcontextprotocol/sdk`, whose newest
protocol version is `2025-11-25`) and the v2 client 2.4.0 (`@modelcontextprotocol/client`, with its default settings).
With both clients both servers connect on `2025-11-25` and list their tools: `analyze_prompt`, `check_tool_call`,
`check_tool_result` and `zn_status`; `secrets_list`, `secrets_http_request`, `secrets_render_file` and `secrets_request`.

In every agent, a shell command longer than 100 KB (counted in characters; this
includes PowerShell and Claude Code's Monitor tool) is blocked, because zn
could not check it within the time the agent waits for the hook. The same
limit applies to a patch (`apply_patch`) in Codex and OpenCode.

## Where to find your agent version

Some notes on this page depend on the version of your agent (for example, the Claude Code version for the PowerShell tool on Windows, or the Codex CLI version for hook events). To see the version of a command-line agent, run its own `--version` option in your own terminal. These are the commands the zn-gate end-to-end tests use to record the agent version:

| Agent | Command |
| --- | --- |
| Claude Code | `claude --version` |
| Codex CLI | `codex --version` |
| OpenCode | `opencode --version` |
| GitHub Copilot CLI | `copilot --version` |

For the other agents (Cursor, Antigravity, the ZCode desktop app, Gemini CLI and GitHub Copilot in VS Code), zn-gate does not document a command. Look in the agent's own documentation for how to see its version.

The version of zn-gate itself is printed by `zn-gate --version`. When you ask for help, give both versions (see [troubleshooting](troubleshooting.md)).

## Settings, skills and instruction files that change in Claude Code

`zn hooks install claude-code` registers two more Claude Code hooks, `ConfigChange`
and `InstructionsLoaded` (the plugin does not; run the install again to add them).
Neither has `onFailure`: a hook that cannot run leaves the session as it was. Only
Claude Code builds that have these events use them.

- **`ConfigChange`** runs when a settings or skill file changes during a session.
  zn blocks the change, so the new file does not take effect, when a project
  settings file (`.claude/settings.json`) now has a critical `zn audit` finding
  that is new since the start of the session (for example a download piped into a
  shell, or the model endpoint moved to another server), or when a skill file now
  holds text a person cannot see (Unicode tag characters or bidirectional
  overrides). zn takes the starting point at the first tool call or prompt of the
  session (or at the first change it sees, if that comes first), before anything
  can have changed it, and only for the project settings file; a finding the file
  already had then is allowed, because `zn audit` reported it when the folder was
  opened. Without a starting point (the session began before the hooks were
  installed) any critical finding blocks, and a blocked finding is never remembered
  as allowed: a change blocked before the first prompt stays blocked for the whole
  session, even after an unrelated edit. A skill
  that quotes a prompt-injection example is allowed. The message
  names the file, the rule and the line (for a settings file), and says to run
  `zn audit`. Your own user settings, your local settings
  (`.claude/settings.local.json`) and managed policy settings are not blocked:
  Claude Code applies policy settings whatever a hook says. Claude Code shows no message for a blocked change; it only writes a line
  to its debug log, so check the decision log or run `zn audit` if a change seems
  to have no effect.
- **`InstructionsLoaded`** runs when `CLAUDE.md` or a `.claude/rules/*.md` file goes
  into context. Claude Code cannot be told to hold the file back and discards the
  output of this hook, so zn only records a file that holds text trying to
  instruct the agent: one notice in the decision log (`hook-instructions_loaded-notice`)
  per session and file content, with the name of the rule and never the text; it is
  not counted as blocked in `zn-gate stats`. A `CLAUDE.md` that is a link to another
  file is read through the link. Files over 1 MiB are not read.
  `AGENTS.md` that Claude Code reads directly is not reported by this event.

## Skills, commands and @file in Claude Code

- **Typed skills and commands**: `UserPromptSubmit` sees only what you typed, not
  what a skill or command expands into.

  zn also registers a `UserPromptExpansion` hook. It checks the expanded text with
  the same detectors as a typed prompt. It refuses the expansion when it contains:

  - a secret value,
  - a private key, or
  - the lines of a `.env` file.

  It says why and what to do next. If the hook cannot run or takes too long, the
  expansion is blocked, like the other prompt hook. Expanded text over 1 MB is
  blocked because it cannot be checked in time.

  The hook needs a Claude Code version that has the `UserPromptExpansion` event
  (builds from about 2.1.141 on; 2.1.110 does not have it). With the plugin, an older
  Claude Code that does not know the event can ignore every hook in the plugin's
  `hooks.json`, so zn's plugin needs Claude Code 2.1.295 or later.

  The hook cannot rewrite the text, so there is no redaction here: the command
  is stopped and you remove the value or save it with `zn secret set`.
- **`!` shell commands inside skills and commands**: Claude Code checks them
  against your permission rules. zn does not confirm that its `PreToolUse` hook
  sees them. To turn them off, set `disableSkillShellExecution: true` in your
  Claude Code settings (in managed settings for a team).
- **MCP tool calls**: zn's `PreToolUse` hook runs for every MCP tool (matcher
  `^(Bash|PowerShell|Monitor|Read|Grep|LSP|Edit|MultiEdit|Write|NotebookEdit|WebFetch)$|^mcp__.*`) and
  checks the call's arguments before it runs.

  - A secret value (stored or recognised) or a `__ZN_` marker is blocked with a reason
    that names the kind.
  - Personal data (email address, phone number, IBAN, card, national ID, and an IP
    address if you turned it on) is not blocked: Claude Code asks you to approve the
    call, and the message names the kind and the server, so you can allow a CRM or a
    mail server to receive it.
  - A secret in the same call wins over personal data (blocked, not asked).

  Calls to zn's own vault server (`secrets_http_request` with a `__ZN_` marker) are
  allowed only when it is the user-scope `secrets` server that
  `zn hooks install claude-code` registers, started with a Node.js and a zn-gate
  `bin/cli.js`, both by full path and outside the project once links are resolved (the
  plugin, which runs its own copy of zn-gate, accepts the one registered from npm).

  Any other server with the same name, such as one in a project's `.mcp.json` or a
  local-scope entry, is checked like any other. This is also true when its command is
  `zn secrets-mcp` (Claude Code looks `zn` up on its `PATH`, where a project folder can
  come first).

  A project install (`--project`) adds no MCP server. The zn-gate plugin registers no
  MCP server since version 1.14.0. Hooks installed by an earlier zn-gate keep the old
  matcher, which skips MCP tools, until you run `zn hooks install claude-code` again.

  What counts as zn's own server:

  - A server with the same name in your organization's `managed-mcp.json`, or passed with
    `--mcp-config` (read on Linux only), counts like a project entry: it is checked like any other.
  - zn's own detector server (`analyze_prompt`, `check_tool_call`, `check_tool_result`) is the user-scope
    `zn-gate` (or `zn`) entry that runs `zn-gate mcp` with a Node.js and a zn-gate `bin/cli.js`, both by
    full path and outside the project once links are resolved, with nothing in its `env` that changes what
    that Node.js loads. Personal data sent to it is not asked about; a secret in the same call is still blocked.
  - An `npx` entry (`npx -y zn-gate mcp`, with or without a version) is not recognised: npx prefers a
    `zn-gate` that the project carries in `node_modules` and reads the project's `.npmrc` registry.
    It is checked like any other server, so personal data sent to it is asked about. So are a bare
    `zn` or `zn-gate` command and a `file:`, `github:` or `npm:` spec.
  - If you turn on the optional cloud check (`ZN_CLOUD=1` with a key, or `zn-gate connect`), the text of an
    `analyze_prompt` call goes to zn's API as written, personal data included, by your choice.
- **`@file` mentions**: Claude Code does not run Read hooks for them, so zn
  cannot check the file when you mention it with `@`. A protected file
  (`.env`, credentials, a private key) is covered only when a tool call reads it.

## Codex CLI hook events

The table lists every Codex hook event named in the official hooks documentation
(learn.chatgpt.com/docs/hooks, checked 2026-10-18; the same event names appear in
openai/codex's generated hook schemas). It says which ones zn installs and why.
The Codex CLI version it was run on is given only where a check was run; that
check used Codex CLI 0.163.0. The runs are in `bench/e2e/codex/scenarios/`: they use a scripted
model provider on 127.0.0.1, so no account or key is needed, and every value is fake. Rows marked
"not tested" are from the documentation only and have not been run against a live Codex.

| Event | zn uses it | What it does for zn |
|---|---|---|
| `PreToolUse` | Yes, matcher `^(Bash\|apply_patch\|mcp__.+)$` | Checks shell commands, patches and MCP call arguments before they run, and denies with zn's reason. Exit code 2 also blocks (documented). zn never answers `allow`. Shell, `apply_patch` and MCP calls checked on 0.163.0: a placeholder or a secret value in the arguments is denied and never reaches the server. |
| `PostToolUse` | Yes, matcher `.*` | Scrubs tool output. Its `decision: "block"` replaces the result with zn's scrubbed copy. Checked on 0.163.0. Opt-in `replaceToolOutputOnSecret` also sends `continue: false` with a `stopReason` for a real secret value. Checked on 0.163.0: the model still gets the scrubbed copy, not the stop text, and the turn goes on; see below. |
| `PermissionRequest` | Yes, deny only | Runs the same check as `PreToolUse` when Codex is about to ask you to approve a call. zn answers `deny` with its reason and never `allow`. Checked on 0.163.0 in the terminal UI: `codex exec` never asks for approval, so the event does not run there. |
| `UserPromptSubmit` | Yes | Blocks a secret pasted into the prompt. Checked on 0.163.0. |
| `SessionStart` | Yes, context only | Adds a short reminder for the model through `additionalContext`: zn protects `.env` files and the vault, and `zn run --secrets NAME -- <command>` runs a command that needs a secret. It checks nothing and never stops the session. Checked on 0.163.0: the reminder is in the first request the model gets. |
| `Stop` | Yes, warn by default | Reviews the model's final answer for a secret value, or for a `__ZN_` placeholder that zn did not see earlier in the session. It warns with `systemMessage`, which you see and the model does not. It blocks, with a reason for the model to rewrite the answer, only with `"stopReview": "block"` under `hooks` in `~/.zn/config.json`; it never blocks when Codex is already continuing because of a Stop hook. Codex 0.163.0 writes each final answer to its session log three times, so zn counts every copy of the answer before it decides that a placeholder is unseen. |
| `SubagentStart` | Yes, context only | The same reminder, for a subagent the model starts with `spawn_agent`. Checked on 0.163.0 with the `multi_agent` feature on: the hook runs, the subagent's model gets the reminder, and the subagent's own tool calls go through zn's `PreToolUse` check (a read of `~/.aws/credentials` by the subagent was denied). Not checked: the `multi_agent_v2` tool. |
| `SubagentStop` | No | Not used. |
| `PreCompact` | No | Not used. |
| `PostCompact` | No | Not used. |
| `SessionEnd` | No | Not used. |
| `PreModelRequest` | No | Not used. Runs before each model request attempt; zn checks tool calls and prompts, not model requests. |
| `PostModelRequest` | No | Not used. Runs after each model request attempt, with its status, error and token usage. |
| `Interrupt` | No | Not used. Runs when you interrupt an active turn on the main thread; its output cannot prevent the interruption or restart the turn, and its default timeout is one second. The official page gives no Codex CLI version for this event (not verified). |

## Why the differences

- **Claude Code**: `PostToolUse` can replace the output of any tool
  (`updatedToolOutput`), and `PreToolUse` can rewrite the input and ask the user
  (`ask` + `updatedInput`). zn never returns `allow`, so your own permission
  rules always apply.

  The output of web fetches, MCP tools and shell commands is also checked
  with the local rules. When they flag text that reads like instructions to
  the agent, zn adds a note (`additionalContext`) telling the agent to treat
  it as data and to tell you. The output is not blocked for this. Turn it off
  with `{"hooks": {"checkToolOutputInstructions": false}}` in
  `~/.zn/config.json`. At most 64 KiB of each output are checked: the first 48 KiB and
  the last 16 KiB.

  Off by default: the same outputs can also be sent to zn's API. This happens only
  after `zn-gate connect` and only if you add `{"hooks": {"cloudCheckToolOutput": true}}`
  to your own `~/.zn/config.json`. That file is read from your operating-system account's
  home folder, so `HOME`, `USERPROFILE`, `ZN_HOME`, `ZN_CLOUD`, `ZN_API_KEY` and a
  project's settings cannot enable this, because a project can set them.

  - An output is sent when the local check did not flag it.
  - What is sent is a sample of at most 16 KiB, counted in bytes of UTF-8 text (the first
    12 KiB and the last 4 KiB), after secrets and personal data (email, phone, IBAN and
    card numbers) are replaced.
  - The cloud can only add the same note (also when its verdict is neither allow nor
    block); a failed call changes nothing.
  - Remove the setting, or set it to `false`, to turn this path off.

  Only the Claude Code hook does this today: the other agents get no note for tool output
  (the same limit as the local check above), so they send nothing.
- **Codex CLI**:
  - `ask` is not supported, so a call zn would ask about (personal data in an
    MCP call, a write to an instruction file, a search over a folder with a
    plain-text `.env`) is denied, with the reason and the way to approve it.
  - Rewriting a call (`updatedInput`) is only accepted together with `allow`,
    which would skip your approval policy, and `ask` is not supported. So zn
    denies a command that carries a `__ZN_<NAME>__` marker in its arguments and tells
    the agent to use `zn run --secrets NAME -- ...`. Once the agent uses it,
    Codex's approval policy applies.
  - PostToolUse cannot rewrite output; `decision: "block"` replaces the result
    with zn's scrubbed copy. The model gets text instead of the structured
    result.
  - Opt-in (`replaceToolOutputOnSecret`, off by default): set `{"hooks": {"replaceToolOutputOnSecret": true}}` in
    `~/.zn/config.json`. When a tool output holds a real secret value (not only a `__ZN_` marker), zn also
    returns `continue: false` with a `stopReason` that names the kind of secret, never the value. Codex's docs
    say it then replaces the tool result with that stop text and carries on. This does not end the turn on
    its own. Checked on Codex CLI 0.163.0: the model still gets the tokenized copy of the output and the turn
    goes on; the stop text is not what the model sees. Markers alone change nothing. Environment variables
    do not turn it on.
  - Codex's own session log keeps the original output.
  - Another tool's `PreToolUse` hook that answers `allow` with `updatedInput` changes the command Codex
    runs, and zn does not see the change: its `PreToolUse` check gets the original command. Checked on
    Codex CLI 0.163.0 with a stand-in hook that turned a harmless `echo` into a read of a credentials file:
    the read ran, and zn's `PostToolUse` check still replaced the secret values in the output before the
    model saw them. Do not install another hook that rewrites commands next to zn's.
  - Hooks are a guardrail, not an enforcement boundary (Codex's own words).
  - **Other tools' hooks (Codex).** Codex runs every matching `PreToolUse` hook at the same time, each with the
    original call. A hook from another tool can answer "allow" with a changed command, and Codex then runs the
    changed command, which zn did not check before it ran. A hook that answers a `PermissionRequest` with "allow"
    can also remove an approval prompt. zn cannot see what another hook does. `zn-gate check` reports Codex as
    not fully protected when your Codex folder (`hooks.json` or `config.toml`) or the project's `.codex` folder
    holds another `PreToolUse` or `PermissionRequest` hook that is not zn's and does not run in the
    background; review it and remove it if you do not need it. After the command has run, zn's
    `PostToolUse` hook sees the command that really ran: it still hides secret values in the output, and
    it withholds the output when that command is one zn blocks. It cannot undo what the command did, and
    it does not read hooks that a plugin or your organization sets.
  - MCP tool calls reach `PreToolUse` (matcher `^(Bash|apply_patch|mcp__.+)$`), and zn checks
    their arguments for secret values and `__ZN_` markers, as it does for Cursor. Installs made
    before this change keep the old matcher until you update them
    (see [upgrading.md](upgrading.md)). Only zn's own `secrets` server, as
    set in `config.toml` (your own or the project's `.codex/config.toml`), may receive
    placeholders. Known limit: a server set on the Codex command line with `-c mcp_servers.secrets...`
    or in a profile is not visible to the hook, so it gets no exception.
  - Approval prompts (`PermissionRequest`, same matcher as PreToolUse): when Codex is about to ask you
    to approve a shell command, a patch or an MCP call, zn runs the same check as before the call. If zn
    would deny it, the request is denied with zn's reason, so no Approve button is shown for it. zn never
    answers Allow there; for every other call it gives no answer, and the approval prompt stays. Installs
    made before this change get the new hook when you update them (see [upgrading.md](upgrading.md)).
  - Final answers (`Stop`): zn only warns, and the warning does not reach the model.

    To have Codex ask the model to rewrite an answer that contains a secret value, set
    `"stopReview": "block"` under `hooks` in `~/.zn/config.json`. zn blocks at most once
    per answer and never when the answer is already a continuation. Installs made before
    this change get the new hook when you update them (see [upgrading.md](upgrading.md)).

    To tell whether a placeholder came from a tool, zn reads the session transcript in
    pieces of 256 KB. It counts every copy of the final answer (Codex writes it to the log
    three times) and finds out whether the placeholder appears anywhere else. A transcript
    larger than 64 MB is not read, so that check is skipped for it.

    Exit codes:

    - A final answer with nothing to report prints nothing and exits with code 0, which
      Codex reads as success.
    - A problem inside zn while it checks an answer also exits with code 0 and prints a
      warning, never code 2, because code 2 would make Codex continue the answer.
  - Checked with Codex CLI 0.163.0 on 2026-10-16: the shell tool (`exec_command`
    inside Codex) reaches hooks as `tool_name: "Bash"`, with the command in
    `tool_input.command`. zn's `PreToolUse` hook blocked `cat .env` and allowed
    an ordinary file, and `PostToolUse` and `UserPromptSubmit` ran as expected.
    New or changed hooks run only after you trust them in `/hooks`
    (`codex exec --dangerously-bypass-hook-trust` skips that for one run, for
    automation that already checks its hooks).
  - `apply_patch` with a local model (Codex CLI 0.163.0, 2026-10-16): Codex offers its
    `apply_patch` tool only to the models in its own catalog, so a local model cannot use
    it; zn checks that tool from its payload (`apply_patch` in the hook matcher, file by
    file). A model that sends `apply_patch` as a shell command reaches zn as `Bash`, and zn
    refuses it: its `***` lines read as file patterns that can match secret files, and the
    message names the file when the patch writes to one such as `.env`. Known difference:
    the `apply_patch` tool may edit `.env` (writes are checked only for `~/.zn` and agent
    settings), while any patch sent as a shell command is refused.
- **Background hooks (Codex).** A Codex hook with `async` set runs in the background and cannot block a call or change a result. If zn's hook is set that way in `hooks.json` or `config.toml` in your Codex folder, `zn-gate check` reports Codex as not protected; remove `async` from zn's hook.
- **Trust and updates (Codex).** Installing zn-gate as a Codex plugin would not skip the `/hooks` review: Codex ignores a plugin's hooks until you review and trust them, and it asks again after every plugin update. zn installs its hooks with `zn hooks install codex` instead, and you trust them in `/hooks`.
- **Ways Codex turns zn's hooks off.** `async`, a `[hooks.state]` entry with `enabled = false` for one of zn's hooks, `[features] hooks = false`, and `allow_managed_hooks_only = true` in your organization's requirements (when zn's hooks are not among the managed ones) each stop zn's hooks from protecting anything, and Codex says nothing. `zn-gate check` reports all four as not protected and says what to change. It reads `hooks.state` only in your own `config.toml`; a setting passed on the Codex command line with `-c` is not seen. The Python package has no `check` command.
- **Settings that turn hooks off.** zn reads the settings files only: the managed settings of Claude Code (`managed-settings.json` and `managed-settings.d/` in `/etc/claude-code`, `/Library/Application Support/ClaudeCode` or `C:\Program Files\ClaudeCode`) and of Codex (`requirements.toml` and `managed_config.toml` in `/etc/codex`, or `requirements.toml` in `%ProgramData%\OpenAI\Codex` and `managed_config.toml` in your Codex folder on Windows), the enterprise `hooks.json` of Cursor (`/etc/cursor/hooks.json`, `/Library/Application Support/Cursor/hooks.json` or `C:\ProgramData\Cursor\hooks.json`), and your own settings. zn also recognises its own hooks in those same managed files (Cursor: the enterprise `hooks.json`; Codex: `[[hooks.<Event>]]` in `requirements.toml`), so `zn-gate check` and `zn-gate status` report an agent set up by your administrator as installed (managed) and name the file. A policy sent through MDM or the agent's cloud is not seen. When such a setting stops every hook, the session-start reminder that zn adds for Codex does not appear either, so `zn-gate check` is where you see it. Cursor runs the hooks of every source, so its enterprise file cannot turn zn's hooks off; zn only warns when zn's hook there lacks `failClosed` on `beforeReadFile` or `beforeSubmitPrompt`, or when the file has hooks without zn's. Hooks set in Cursor's team dashboard are not seen.
- **Copilot CLI (experimental; VS Code uses the same hooks)** (`zn hooks install copilot [--project]`;
  `zn-gate check` and `zn-gate init` list it as "GitHub Copilot (CLI experimental, VS Code not tested)").
  What the official documentation says, read 2026-10-30: VS Code's page on
  hooks (<https://code.visualstudio.com/docs/agent-customization/hooks>, in
  Preview there) says "VS Code, the GitHub Copilot app, and GitHub Copilot CLI
  share this harness and its hook format", that it loads "User hook files in
  `~/.copilot/hooks/`, or `$COPILOT_HOME/hooks/`" and "`.github/hooks/*.json`
  at the repository root", and that a command hook can use `bash` / `powershell`
  commands and `timeoutSec`. Those are the files and the format zn writes. The
  event names, exit codes and timeout rules are in GitHub's hooks reference
  (<https://docs.github.com/en/copilot/reference/hooks-reference>).
  Evidence: documented for VS Code, **not tested in the VS Code app**; run end
  to end with Copilot CLI 1.0.98 against a scripted model provider: 0 secret
  values sent. Covered: `preToolUse` blocks reads and writes of secret files by
  path, shell commands that handle secrets, and edits of Copilot's own hook and
  settings files; `postToolUse` replaces secret values in the results of
  read-type and shell tools (successful results only). zn writes its own
  `zn-gate.json` in `~/.copilot/hooks/` (or `$COPILOT_HOME/hooks/` when you set
  a custom Copilot folder) and, with `--project`, in `.github/hooks/`. Not
  covered, and limits:
  - **A typed prompt cannot be blocked.** Copilot's `userPromptSubmitted` event
    exists, but GitHub says "Command and HTTP config-file `userPromptSubmitted`
    hooks have their output dropped" (VS Code: "command-hook output is ignored
    for `userPromptSubmitted`"). A secret pasted into the chat is not stopped,
    and zn installs no prompt hook.
  - **A hook that times out lets the call through, by Copilot's design.**
    GitHub: "Timeouts are fail-open for every event, including `preToolUse`".
    No setting in the hook format changes that. zn does not rely on it: it
    sets `timeoutSec` to 15 and answers a check that is still running after 11
    seconds with a deny (exit code 2). What is left open is a hook that never
    got to start its own timer, for example when Node.js does not start in 11
    seconds. A hook that cannot start or exits with another code is a deny for
    `preToolUse`, per the same reference ("Denied by preToolUse hook (hook
    errored)").
  - **The project's Claude Code hooks may run next to zn's.** Copilot also
    reads the repository's `.claude/settings.json` and
    `.claude/settings.local.json` with no setting needed ("Cross-tool
    `.claude/settings.json` and `.claude/settings.local.json` files in the
    repository are also read", GitHub's hooks reference; VS Code: the Copilot
    harness is shared by VS Code, the GitHub Copilot app and Copilot CLI, and
    "applicable hooks from multiple sources run together"). `chat.useClaudeHooks`
    belongs to VS Code's older Local harness, not to this one. With
    `zn hooks install claude-code --project` and Copilot set up too, one shell
    call runs zn twice: both answer the same, and the check takes about twice as
    long (measured by running both installed hooks the way the documented harness
    starts them, with a fake `.env`; not in VS Code or Copilot CLI: 91 ms and
    101 ms, two Node.js starts, for one `cat .env` call, instead of one). Not a protection gap; `zn-gate check`
    says so and names the command that keeps one of them. Hooks in your user
    `~/.claude/settings.json` are not read by Copilot.
  - VS Code also has an older "Local" hook harness; its discovery and payloads
    are described in a separate reference that zn has not checked, so zn
    documents the Copilot harness (the default one in the docs) only.
  - Machine policy hooks in `/etc/github-copilot/policy.d` run in addition and
    are not seen by zn.
  - MCP tools Copilot does not name as read or shell tools are not checked and
    their output is not scrubbed. The docs do not list the argument names of
    each tool, so zn refuses a known tool whose arguments it cannot read.
  - Not tested on Windows.
  - Copilot's own session log (`events.jsonl`) keeps the original tool output
    on your machine.
  - `disableAllHooks` in zn's file or in `.github/copilot/settings(.local).json`
    turns the hooks off; `zn-gate check` reports it.
- **Gemini CLI** (experimental: `zn hooks install gemini [--project]`;
  `zn-gate check` lists it as "Gemini CLI (experimental)"). Google's blog post of 19 May 2026 says that on 18 June 2026 Gemini CLI stopped serving requests for Google AI Pro and Ultra accounts, and that Antigravity CLI keeps hooks ([source](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/), checked 2026-11-06). The post does not call Gemini CLI deprecated, replaced or legacy, so this doc does not label it so. Whether it still serves other accounts is not verified here.
  Covered: `BeforeTool` blocks reads and writes of secret files by path, shell
  commands that handle secrets, and edits of Gemini CLI's own settings files.
  zn adds its hook to `~/.gemini/settings.json` (or `.gemini/settings.json`
  with `--project`). Checked end to end with Gemini CLI 0.64.0 against a
  scripted model provider. Not covered, and limits:
  - What a tool returns is not changed: zn does not use `AfterTool`, so a
    value printed by a command or a file the agent may read reaches the model.
    Keep secrets in the vault.
  - Gemini CLI hooks cannot ask you for confirmation, so a call zn would ask
    about is blocked, and the reason says what was held back and how to approve
    it (run it yourself outside the agent). A call zn has no objection to gets
    no answer (Gemini CLI's own approval applies). A pasted secret in a typed prompt is not checked.
  - Gemini CLI lets a call run when a hook crashes or times out: only an
    explicit refusal (exit code 2) blocks. zn blocks instead: a user install goes
    through a small launcher script, and a project install through a start guard,
    that answer a hook that fails (including when the Node.js zn was installed
    with is gone) with a block, and zn sets a 15-second timeout on its hook and
    blocks a check that has not finished after 11 seconds (see
    "If your agent blocks every prompt"). Hooks written before zn-gate 1.14.0
    do not have these answers.
  - A project hook stays untrusted until you approve it in Gemini CLI, and it
    runs `zn` from your PATH, so every teammate needs zn-gate installed.
  - `hooksConfig.enabled: false`, a name in `hooksConfig.disabled` or
    `/hooks disable` turn the hook off; `zn-gate check` reports them.
- **Cursor** (best effort: its hook documentation leaves the input of some
  tools open, and zn fails closed where it cannot read a path):
  - `beforeReadFile` can only allow or deny. zn sets `failClosed: true` on it
    and on `beforeSubmitPrompt`, so a hook that crashes or times out blocks the
    read or the prompt.
  - `beforeMCPExecution` denies an MCP call whose arguments carry a
    `__ZN_<NAME>__` marker or a secret value, and names the kind of secret,
    never its value. The one exception for markers is zn's own `secrets`
    server, identified by the exact command `zn hooks install` writes; a
    server reached by URL, or one that only has the name, is not zn's own.
    Arguments over 1 MB (counted in characters) are denied, because zn cannot
    check them. Other calls get no answer, so Cursor's own MCP approval still
    applies. This hook, like
    `beforeShellExecution` and `preToolUse`, has no `failClosed`: zn gives no
    answer when it has no objection, and Cursor treats an empty answer as a
    block when `failClosed` is set, which would block every such call. The
    trade-off: if this hook crashes or times out, the call runs unchecked. (If it cannot start
    because its Node.js is gone, the launcher script described above blocks the call.)
    Cursor documents no neutral answer for these hooks: an `allow` could skip
    Cursor's own approval, and an empty object is not a documented permission
    answer. `zn hooks install cursor` therefore sets `failClosed` on
    `beforeReadFile` and `beforeSubmitPrompt` only.
  - `preToolUse` (Write, Delete, Grep) checks the file a call names with the
    same rules as the other tools. Cursor does not document the input keys of
    these tools, so zn looks for the usual names (`file_path`, `path`,
    `target_file`). A write whose file cannot be read is refused.
  - A call zn has no objection to gets no answer, not `allow`: an `allow` could
    skip Cursor's own confirmations. A Grep without a `path` searches the whole
    workspace, so files that zn would shadow or refuse can be found that way;
    zn does not filter those results.
  - `postToolUse` can only replace the output of MCP tools. Checked again on
    2026-10-17: no Cursor hook can change shell or file output before the model
    sees it. `afterShellExecution` receives the output but returns nothing,
    there is no hook after a file read (`beforeReadFile` can only allow or deny),
    and `additional_context` from `postToolUse` is added after a result instead
    of replacing it.
  - `preToolUse` rewrites only together with `allow`, and does not enforce `ask`, and neither does the MCP hook: a call zn would ask about is blocked there, with the reason and how to approve it. Only `beforeShellExecution` keeps the question.
  - Not covered: a secret written inside inline code (for example
    `python -c "open(...)"`) is checked only where zn can read the path as a word.
  - **A secret printed by a shell command, or in a file the agent reads that is
    not blocked, reaches the model.** Shadow your `.env` files and keep secrets
    in the vault.
  - The Cursor CLI (`cursor-agent`) is not covered: its hook support is not
    documented and is reported incomplete.
- **OpenCode**:
  - `tool.execute.before` and `tool.execute.after` let zn change arguments and
    output in place.
  - The arguments of an MCP tool call are checked before the call runs, as for
    Claude Code and Cursor: a placeholder or a secret value in them is blocked,
    except for the `secrets` MCP server that zn itself installs. Personal data
    goes through the same check as for Claude Code and Cursor (it follows the
    egress setting; where zn would ask, OpenCode shows a block).
  - zn never restores detected values into arguments, because OpenCode keeps
    the arguments it ran with in the session, where the model can read them.
  - zn does not rely on `shell.env`, which the current bash tool does not apply.
  - The model sees the wrapped command in its own history, including the
    local paths of `node` and zn (no secret value).
  - Live output that OpenCode stores while a command runs stays in its local
    database.
  - On Windows, OpenCode's command tool runs in PowerShell unless the `SHELL`
    environment variable names another shell (measured with OpenCode 1.19.3 on
    Windows Server 2022: with `SHELL` unset it used PowerShell, and with `SHELL`
    set to Git Bash it used Git Bash). zn follows the same rule. When `SHELL` is
    unset, or names anything other than a bash-like shell (`bash`, `sh`, `zsh`),
    zn checks and wraps the command as PowerShell, the way it does for Claude
    Code's PowerShell tool: the command must be one program with plain arguments
    (no pipeline, variable or script block), and zn says so when it is not. When
    `SHELL` names a bash-like shell, such as Git Bash, commands are wrapped for
    bash as before. On macOS and Linux only an explicit `powershell` or `pwsh`
    in `SHELL` selects the PowerShell form. The plugin sends zn only the shell's
    program name (never its path) and the platform.

## zn Team policy choices by zn-gate version

The organization policy sets one choice per rule: Not blocked, Warn or Block
(details in [team.md](team.md#the-three-choices-not-blocked-warn-block)).

| zn-gate version | Block (`deny`) | Warn (`warn`) |
|---|---|---|
| 1.6.0 to 1.7.x | Yes | No. The zn service removes the `warn` field: the rule's other limits still apply, but there is no notice and no `warn` record. |
| 1.8.0 and later | Yes | Yes |

zn-gate tells the server on each policy download which policy features it
understands, so `warn` rules are sent only to 1.8.0 and later.

### Which agents the policy covers

The organization policy is applied by the vault, so it holds for Claude Code,
Codex and Cursor, through `zn run` and the `secrets` MCP server. For Cursor, zn
cannot rewrite a shell command or put a value into a file: a shell command with
a `__ZN_` marker is blocked, whatever the policy says, with the instruction to
use `zn run --`, an MCP call with a marker or a secret value is
blocked, and a marker written into a file stays a marker. The `secrets` MCP
server is added to Cursor by hand (`zn hooks install cursor` prints the line).
Tested through the vault, the `secrets` server and Cursor's hook adapter; not
run with the Cursor app itself. Details in
[team.md](team.md#which-agents-the-policy-covers).

## Files a `--project` install writes

A project install names `zn` on your PATH (`zn hook <agent>`), not the paths of
your user, so these files can be committed. Add them to `.gitignore` if you
want them to stay on your machine. Each agent's own hook trust still applies
(Codex asks you to review project hooks in `/hooks`).

The hook command runs `zn` from your PATH inside a small start guard
(`sh -c ...`, and PowerShell where the agent has a Windows command). If `zn` or
Node.js cannot start, for example on a teammate's machine that has not
installed zn-gate, the guard answers with the agent's own block instead of
letting the call run: exit code 2 with the reason for Claude Code, Codex,
Cursor and Gemini CLI (on Windows, Cursor and Gemini CLI get a deny answer on
stdout and exit code 0 instead), and a deny answer for Copilot CLI, Antigravity
and the Codex permission request. On events that cannot block (after a tool
ran) it only warns. OpenCode's project
plugin blocks by itself when `zn` cannot start. ZCode does not run project
hooks. A project file written by zn-gate 1.13 or earlier holds a bare
`zn hook <agent>` that fails open: run `zn hooks install <agent> --project`
again. `zn-gate check` reports the bare form as NOT protected when the agent
is not set up for your user; when it is, the bare form shows as a note under
OK. A guard that looks like zn's but differs from the one zn writes is reported
as modified in the same way.

| Agent | File |
|---|---|
| Claude Code | `.claude/settings.json` |
| Codex CLI | `.codex/hooks.json` |
| Cursor | `.cursor/hooks.json` |
| OpenCode | `.opencode/plugins/zn-gate.js` |

A user install writes the same files under your home directory and names the
node and runner paths of that install.

A teammate who clones the project without zn on PATH gets no checks from these
files, because the hook command runs zn from PATH. Claude Code 2.1.295 or later
then blocks tool calls, prompts and typed-command expansions (the hooks are set
to block when they cannot run); older Claude Code versions and Codex let the
call go ahead. Cursor blocks file reads and prompts (those hooks fail closed)
and lets the other calls go ahead; OpenCode blocks calls and messages (see
[what each agent does when the hook cannot start](#if-your-agent-blocks-every-prompt)). In Claude Code, Codex and Cursor, the
output of a tool that already ran reaches the model without zn's cleaning,
because the hook that runs after a tool cannot block it; OpenCode withholds that
output.
Install zn on every machine that runs the agent.

## If your agent blocks every prompt

A hook that does not finish is answered by zn too, for every agent. As the hook starts, before it reads
its input, a timer is armed 4 seconds before the hook timeout zn sets for that agent (Claude Code, Copilot CLI,
Gemini CLI and Antigravity: 15 seconds, so 11; OpenCode: 20, so 16; Codex CLI, Cursor and ZCode: 30, so
26). If the check has not finished by then, including when the input never ends, zn answers the event with
the block of its own agent (exit code 2, or the agent's deny answer) and exits: a tool call or prompt is
blocked, a Stop event is only warned about, and the output of a tool that already ran is replaced by a short
notice. A check of the rules that is still computing at that moment, for example on a very long command, is stopped
too (since 1.19.0). The same answer is given when the hook is told to stop (SIGTERM, SIGHUP, SIGINT). The vault is
waited for at most until 3 seconds before that, so a slow vault ends as "not checked" with its own reason.
The launcher scripts (the POSIX ones, and on Windows ZCode's) add a second deadline, 2 seconds before the
agent's timeout, that stops the whole hook (and anything it started) and answers the same block, for the case
where the hook is stuck before it can start its own timer; the same answer is given when the launcher itself
is told to stop. On Windows, Claude Code, Codex CLI, Cursor, Gemini CLI and Antigravity have the first timer
only, and Copilot CLI has no launcher at all, so it has the first timer on every system.

When zn's hook cannot start (for example, the Node.js it was installed with was
removed, and `node` or `zn` is not on the PATH of the agent), what happens
depends on the agent and on how the hooks were installed. A user install
(`zn hooks install <agent>`) writes a small launcher script as the hook command
(`~/.zn/hooks/zn-hook-<agent>.sh`; on Windows, for Codex CLI, Cursor, Gemini CLI
and Antigravity, the same steps written inline in PowerShell). It runs the
Node.js it was installed with, while its runner and the other zn-gate files it
loads still have the SHA-256 recorded at install time (the inline PowerShell hooks on Windows check neither the runner
nor the other files; never a `zn` from the PATH, except in those inline PowerShell hooks on Windows), else it answers the
block itself, without Node.js. A project install (`--project`) names `zn` on
the PATH inside a short start guard (`sh -c`, PowerShell on Windows) that gives
the same block when `zn` or Node.js is missing or fails, so it behaves like a
user install. Hooks written by an older zn-gate (up to 1.13.1), including project
installs, and the plugins keep a plain command. Agent by agent:

- **Claude Code**: with a user install, tool calls, prompts and typed-command
  expansions are blocked in every Claude Code version; after a tool has run, zn
  only warns in the session, so that output reaches the model unscrubbed. A
  project install does the same. With the plugin or older hooks, Claude Code
  2.1.295 or later
  blocks tool calls, prompts and typed-command expansions (the hooks carry
  `onFailure: "block"`), and earlier versions let them go ahead.
- **Codex CLI**: with a user install, tool calls, prompts and permission
  requests are blocked, and after a tool has run zn only warns. A project
  install does the same. With the plugin or older hooks, Codex reports a hook
  failure and carries on: tool calls and prompts go ahead unchecked. A tool call whose
  hook does not answer in time is blocked by Codex 0.173.0 or later with hooks installed
  by zn-gate 1.19.1 or later (they carry `onFailure: "block"`); otherwise it goes ahead.
- **Cursor**: with a user install, shell commands, MCP calls, file reads,
  prompts and `preToolUse` calls (Write, Delete, Grep) are blocked, and after a
  tool has run zn only warns. A project install does the same. With the
  plugin, shell commands, file reads, prompts and `preToolUse` calls are blocked
  (its hooks are `failClosed`). With older hooks, only file reads and prompts
  are blocked; the other calls go ahead.
- **Gemini CLI**: with a user install or a project install, tool calls are
  blocked. With hooks written before zn-gate 1.14.0, Gemini CLI shows a warning
  and the tool call runs.
- **GitHub Copilot CLI**: a hook command that cannot start fails closed for
  `preToolUse`, so the tool call is blocked; the hook that runs after a tool
  fails open, so that output is not scrubbed. Copilot has no launcher; zn
  sets a 15-second timeout on its hooks and blocks the call itself at 11 seconds
  (Copilot lets a call through when a hook times out).
- **OpenCode**: the plugin starts the hook itself. When the hook cannot start,
  times out or gives no valid answer, the tool call is blocked, the message is
  not sent and the tool output is withheld, for user and project installs alike.
- **Antigravity**: Antigravity's documentation (hooks page, read 17 December 2026) says a
  hook that fails to start, exits non-zero, times out or prints invalid output is logged
  and ignored, so the call runs; our October 2026 tests found every tool call denied, and we
  have not repeated them. With a user install, the launcher answers a deny with the repair step
  and exit 0, the form the documentation asks of a safety gate. A project
  install wraps `zn hook antigravity` in a one-line guard (`sh -c`, PowerShell on
  Windows), so a missing `zn` or `node` ends in that deny too. Only hooks installed
  by an older zn-gate keep the plain command: for those, zn-gate cannot promise
  anything (the call may be blocked with no message from zn, or run). Every refusal of zn
  itself (its own check times out or crashes, an unreadable event, or the launcher fails) prints the
  deny and exits with code 0, so Antigravity does not count it as a failed hook. This is checked in tests on macOS and Linux (the runner, the launcher script and the project guard); the Windows PowerShell scripts are written to exit 0 in the same way, but our tests do not run them. If zn cannot write its answer to stdout at all (for example the agent closed the pipe), no deny can be sent: zn then exits non-zero, and by the documentation Antigravity may let the call run, because it has no other block that zn could use. Not tested: a hook
  that runs past its time limit, and how the current Antigravity treats a failed hook.
- **ZCode**: ZCode's documentation does not say what happens when a hook fails; in our tests with the ZCode desktop app 3.16.3 on Linux, a hook that failed (an exit code other than 2, a crash or a timeout) let the call run, and only exit code 2 or a deny answer blocked it. With the user install (the only one
  ZCode has), the launcher exits 2 with the repair step on tool calls, permission
  requests and prompts, and after a tool has run zn only warns (a `systemMessage`
  answer with exit code 0; the zn-gate plugin's script instead writes the warning as
  plain text on stderr with exit code 0, and ZCode does not document whether it
  shows that text). The launcher also
  stops a hook that has not finished after 2 minutes and blocks the call, on Windows
  too; zn sets a 5-minute timeout on its hook entries. If a hook takes longer than
  5 minutes (a very busy computer), ZCode runs the call. If ZCode cannot
  start the launcher itself (the file deleted or not executable), the call goes
  ahead unchecked.
  After a tool has run, a post-tool event whose check timed out gets a notice that the check timed out and that the output was not withheld (exit 0), and an event over 32 MiB gets a notice that ZCode cannot withhold that output (exit 0). The tool had already run, so a block would not hold the output back.

`zn-gate check` says which agents are in this state.

This usually happens after Node.js is upgraded, moved or removed (for example with nvm). The fix, step by step
(or turning zn off for that agent until it is fixed), is in [upgrading.md](upgrading.md#nodejs-was-upgraded-moved-or-removed-nvm-fnm-homebrew).

## Antigravity when its hook cannot start

Antigravity's documentation ([hooks page](https://antigravity.google/docs/hooks), read 17 December 2026) says that for user and project hooks, "execution failures are logged and ignored so the agent continues as if the hook produced no output". It lists a missing or non-executable binary, a non-zero exit code, a timeout, invalid JSON output and an unrecognized `decision` as execution failures, and it says a safety gate must exit `0` with `{"decision": "deny"}`.

What we observed in our own tests (Windows, Antigravity IDE and CLI, 2026-10-20, before that text was on the page): Antigravity denied every tool call, with an empty reason, when a PreToolUse hook:

- could not start,
- printed nothing,
- printed text that is not JSON, or
- printed `{}`.

We have not repeated that test against the current documentation, so we cannot say which behavior your version has. Not tested: a hook that runs past its time limit, and organization settings that turn hooks off.

zn fails closed too:

- It prints an explicit allow or deny for every event.
- An internal error becomes a deny with a plain reason.
- A check that has not finished 5 seconds before the hook's timeout is answered with a deny.
- Every one of these denials is printed with exit code 0, because Antigravity ignores a hook that exits with a non-zero code. This is checked in tests on macOS and Linux (the runner, the launcher script and the project guard); the Windows PowerShell scripts are written to exit 0 in the same way, but our tests do not run them. If zn cannot write its answer to stdout at all (for example the agent closed the pipe), no deny can be sent: zn then exits non-zero, and by the documentation Antigravity may let the call run, because it has no other block that zn could use.

`zn hooks install antigravity` starts the hook once with a harmless test event and reports if it does not answer with a valid decision.

Antigravity runs file searches through the shell, so zn checks them as commands (see [the Antigravity page](editors/antigravity.md)).

Other hooks: Antigravity documents `allow` as "delegating to the next hook or default policy", but not in which order hooks run, which answer wins when they disagree, or how hooks from a CLI plugin (a plugin's own `hooks.json`) rank against yours. So zn cannot promise that its deny holds against another hook that runs for the same tool call. `zn-gate check` lists other enabled `PreToolUse` hooks in your hooks file and in the project's `.agents/hooks.json` as a note; it cannot see plugin hooks. In our tests Antigravity did not always run other plugins' hooks alongside zn's; zn's hooks always ran and its deny always applied.

Without help, a hook that cannot start would block the tool call with no message from zn, or let it run. So `zn hooks install antigravity` writes a small launcher script (`~/.zn/hooks/zn-hook-antigravity.sh`, run by `sh`) as the user hook command; on Windows the same steps are written inline as a PowerShell command. The launcher runs the Node.js and runner zn-gate was installed with, but only while the runner still has the SHA-256 recorded at install time (`npm update -g zn-gate` refreshes it by itself; with `--ignore-scripts`, run `zn hooks install antigravity` again), never a `zn` from your PATH (on Windows the inline PowerShell hook still does), and if they cannot run it needs no Node.js to answer Antigravity's deny format, `{"decision":"deny","reason":"..."}`, with the repair step: install zn-gate (`npm install -g zn-gate`) and run `zn hooks install antigravity` again. A hook that starts and then fails is answered with a deny too (run `zn-gate check` to see why). `zn-gate check` reports a launcher whose Node.js is gone. A project install (`--project`) cannot name this machine's launcher, because `.agents/hooks.json` is shared through the repository. It writes `zn hook antigravity` inside a one-line guard instead (`sh -c` on macOS and Linux, an encoded PowerShell command on Windows): if `zn` or `node` is not on the PATH, or zn fails after it starts, the guard prints the same deny with the repair step (`npm install -g zn-gate`). The command is written for the kind of machine that ran the install, so a teammate on the other kind runs `zn hooks install antigravity --project` in their own copy of the project. The launcher path is written without quotes, because Antigravity runs the command without a shell and a quote would become part of the file name. For the same reason the launcher path cannot contain a space: if your home folder has one (for example `/Users/Example User`), `zn hooks install antigravity` stops with a message instead of writing a hook that never starts, and `zn-gate check` does not report such a hook as working. Choose a folder that you own, whose path has no spaces, and run `ZN_HOOK_DIR=<that folder> zn hooks install antigravity`. zn-gate uses that folder only if the path has no link and the folder and every folder above it (up to `/`) is owned by you or by root and has no write for group or others, with no exception for the sticky bit (so `/tmp` and shared folders are refused), because the launcher it holds runs on every tool call; otherwise it refuses, before writing anything, and says why. On Windows the Antigravity hook is written inline and does not use `ZN_HOOK_DIR`. Hooks installed by an older zn-gate (the plain command, or the launcher path in quotes) do not start in Antigravity: `zn-gate check` says so, and `zn hooks install antigravity` fixes it.

## Agent memory and instruction files

Agents read some files at the start of every session as standing instructions or memory. Text written there outlives the session, so zn asks before the agent writes to them: `MEMORY.md`, `SOUL.md`, `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.cursor/rules/*`, `.github/copilot-instructions.md` and Claude Code's memory folders (`~/.claude/projects/*/memory/*`). Reading them is always allowed. The message names the file and says to approve only if you asked for the change.

What counts as a write: the file tools (Write, Edit, MultiEdit, NotebookEdit and their equivalents), a shell redirection (`>`, `>>`), `tee`, `cp`, `mv`, `install`, `rsync`, `dd of=`, `touch`, `truncate`, an in-place `sed -i` or `perl -i`, a download saved with `curl -o` / `--output` or `wget -O` / `--output-document`, and the PowerShell writers (`Set-Content`, `Add-Content`, `Out-File`, `Copy-Item`, `Move-Item`). Only the command word counts, after `sudo`, `env`, `nohup`, `time`, `xargs` and variable assignments, so `grep -n patch CLAUDE.md` is a read. A copy or move into a directory (`cp CLAUDE.md sub/`, `cp -t sub CLAUDE.md`) is checked under the name the file gets there. Links are followed. Code run by an interpreter (`python -c "open(...)"`) is not read, and neither are writers zn does not know, such as `sponge` or `awk -i inplace`.

A shell command that names more than 64 files it could write is not read to the end: it asks (and is refused in strict mode) with a message saying it names too many files to check, as a write to an instruction file does. Split the command to avoid the question.

Claude Code saves automatic memory under `~/.claude/projects/*/memory`, so it asks each time it saves there. In `claude -p`, GitHub Copilot autopilot and other modes without a person to answer, a question counts as a refusal. A file directly in an agent's own configuration folder, such as `~/.claude/CLAUDE.md`, was already refused outright and stays refused.

Settings in `~/.zn/config.json`:

| Setting | Effect |
| --- | --- |
| not set | ask (the default) |
| `{"hooks": {"agentInstructionWrites": "deny"}}` or `{"hooks": {"strict": true}}` | refuse the write |
| `{"hooks": {"agentInstructionWrites": "off"}}` (also `false` or `"allow"`) | no check |

`ZN_STRICT=1` in the environment also refuses these writes. The environment can only add protection: turning the check off is only possible from the config file, which the agent's file tools cannot write.

Agents that cannot ask the user block the write instead of leaving it silent, with a message that names the file and says how to approve it (run the change yourself outside the agent, or set `agentInstructionWrites` to `"off"` if you never want the question). Strict mode refuses the write outright in every agent:

| Agent | Asks about these writes |
| --- | --- |
| Claude Code, GitHub Copilot CLI, Antigravity | Yes, file tools and shell commands |
| Cursor | Shell commands ask; the file tools (Write, Delete) are blocked with the way to approve |
| Codex CLI, Gemini CLI, OpenCode | Blocked with the way to approve (the agent cannot show a question) |

A tool that an adapter reports only as a generic file access (some Gemini CLI, Copilot and Antigravity tools) is not asked about: zn cannot tell a read from a write there, and reading these files is never a question.

## Limits that apply to every agent

- **A malformed tool call is refused.** A call that names no tool, a shell call
  without a command, a read without a file, or (in Gemini CLI and Antigravity,
  where zn registers one event) a payload with no tool call at all is blocked in
  every agent, never allowed. The reason says that zn could not read the call.

- **An event zn cannot read is refused.** Empty stdin, or stdin that is not
  JSON, exits with code 2 and the reason on stderr. Claude Code and Codex block
  the call on exit code 2; Cursor also gets its deny answer. Setting
  `whenUnavailable` to `"allow"` in `~/.zn/config.json` lets such events pass.
  The Codex `Stop` event is the exception: zn never blocks it, because exit code 2 would
  make Codex continue the answer. It reports the problem on stderr, and a failure inside
  zn prints a warning instead.

- **A path on another computer is judged by its name.** zn does not look up
  `\\server\share`, `//server/share` or `/net/server` before a call is approved, because
  a computer that does not answer would hold the hook past the agent's time limit (since 1.19.1).
  A `.env` file, a key file or a pattern there is refused and a search there asks; other files
  are allowed as anywhere else. The shares of your home folder, of the project and of the folder
  zn is installed in are looked up. On Windows a drive letter counts as another computer unless it is the
  drive of Windows, of your account, of the project, of zn or of Node.js, so a second disk does too, also
  when `ZN_HOME` or another variable names it. A command that puts a link on such a place is refused (`ln`,
  `mklink`, `New-Item`, `fsutil`, `subst`, a link moved or copied there), because zn would not see where it
  leads. Limit: zn does not follow a link that is on such a place: one that was there before, one that another
  program makes, one inside a folder moved there, or one that the owner of the other computer put there. A file
  there that is a link to a protected file of this computer is judged by the name of the link, and so is a drive
  letter that already stands for a folder of this computer. In 1.19.0 these were followed. A
  project or home folder that is itself on another computer can still make the check late, and so can a
  Linux or macOS folder where a network disk is mounted under a local name. The same goes for a `TEMP`, `TMP` or
  `TMPDIR` folder, or a `PATH` entry, that names another computer: the program that starts the hook uses them
  before the hook runs.

- **The unlocked vault answers any program of your user.** A command the
  agent runs can ask the vault daemon for a stored secret by name; the
  command allow-list, first-use confirmation and host rules protect `zn run`
  and the `secrets` MCP server, not that direct request. Lock the vault when
  you do not need it and keep your agent's own approval rules for commands on.
  Details: [threat-model.md](threat-model.md#what-the-vault-daemon-protects-and-what-it-does-not).
- **Approved scripts, and every program on macOS and Windows,** are started by
  path right after zn's last check; see
  [threat-model.md](threat-model.md#starting-the-approved-program).

## Not covered yet

Hermes Agent and the Cursor CLI. Gemini CLI has experimental hooks (see its entry above).

`zn run --egress-allow` (opt-in) limits which hosts a command reaches over HTTP(S) through a local proxy. It
covers programs that read the proxy variables (in Node, only versions that honour `NODE_USE_ENV_PROXY`), not
programs that ignore them, raw sockets or DNS; see
[Egress allowlist for `zn run`](secrets.md#egress-allowlist-for-zn-run).

## Which agent versions were tested

When you test a row of this page, say which agent version you used and when, in the same cell or sentence as the claim, so a reader can see how old it is. Use one short sentence:

```text
Checked on <agent> <version> on <system>, <YYYY-MM-DD>.
```

For example: `Checked on Codex CLI 0.163.0 on Linux, 2026-10-17.` (the numbers here are an example, not a test result).

- **Version:** copy it from the agent's own version command, not from memory, and write it as the agent prints it (for example `0.163.0`).
- **Date:** the day you ran the check, as `YYYY-MM-DD`.
- **System:** name it only when the result depends on it (Linux, macOS, Windows).
- **What you checked:** if the check was narrower than the row, say so in the same sentence (for example "hook command only, no agent started").
- **Not tested:** write "not tested" for a version or system you did not run. Do not copy a version from another row.
- **A new test replaces the old note:** change the version and the date; do not add a second note next to it.

The table at the top of this page ("Tested in the last release") has one row per agent. Fill its cells the same way, from one run:

```text
| <agent> | <agent version, or what was run> | <YYYY-MM-DD> | <zn-gate version> |
```

For example: `| Codex CLI | 0.163.0 | 2026-10-17 | 1.15.0 |` (the numbers here are an example, not a test result).

- **Agent version tested:** the version, written as in the list above. When no agent was started, write `Hook command only (no agent started)`, as the table does now. When the agent was not run in this release, write `not tested in this release`.
- **Tested on:** the day of the run, as `YYYY-MM-DD`. Write `-` when the row was not tested.
- **zn-gate version:** the zn-gate release you ran, for example `1.15.0`. Write `-` when the row was not tested.
- **One run, one row:** all three cells come from the same run. Change them together; do not leave the date of an older run next to a new version.
