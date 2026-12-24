# OpenCode

> **OpenCode 2.x:** OpenCode 2.x runs only plugins written for its own plugin API, and says so: "V1 plugin implementations do not run in V2" (<https://opencode.ai/docs/build/plugins/migrate-v1>). The plugin that `zn hooks install opencode` writes now works on both: OpenCode 1.x and OpenCode 2.x. A plugin written by zn-gate 1.19.0 or earlier is a 1.x plugin, and OpenCode 2.x does not load it, so nothing of zn protects OpenCode there: update zn-gate, run `zn hooks install opencode` again and restart OpenCode. `zn-gate check` tells you when this is the case.

Set up zn-gate in OpenCode in two minutes, then the technical details: the plugin that runs zn's checks inside OpenCode, what it does with tool calls, tool results and chat messages, and what OpenCode does not let zn-gate cover.

## Install (no coding needed)

1. **Check that Node.js is installed.** In your own terminal, paste `node --version` and press Enter. If you see a version number, go on: zn-gate needs Node.js 18 or later. If you see "command not found", install the **LTS** version from [nodejs.org](https://nodejs.org/).

2. **Install zn-gate and turn on its protection for OpenCode.** Run every command in your own terminal. Paste each line and press Enter after each one:

   ```bash
   npm install -g zn-gate
   zn hooks install opencode
   ```

   The hooks need zn-gate 1.5 or later from npm. On a Mac, if you see `EACCES`, follow npm's guide to [fixing permission errors](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally/). On Windows, if PowerShell says running scripts is disabled, see [the PowerShell message](../troubleshooting.md#3-running-scripts-is-disabled-on-this-system-windows).

   The install writes the plugin file `~/.config/opencode/plugins/zn-gate.js` (all your projects), or `.opencode/plugins/zn-gate.js` in one project when you run `zn hooks install opencode --project` from that project's folder. A plugin file that is there already and was not written by zn is left unchanged. The install also prints an optional hint: to let OpenCode use the secrets kept in zn's vault, add the `secrets` MCP server in your own `~/.config/opencode/opencode.json`: directly under `mcp` in OpenCode 1.x (`"mcp": { "secrets": { ... } }`), or under `mcp.servers` in OpenCode 2.x (`"mcp": { "servers": { "secrets": { ... } } }`). OpenCode's own page says "To configure a server by hand, give it a unique name under `mcp.servers`" and "V2 does not place server names directly under `mcp`" (<https://opencode.ai/docs/mcp-servers>). zn-gate reads both shapes everywhere it looks at OpenCode's MCP servers: the check on MCP tool calls, `zn audit` and its baseline. zn lets that server's calls carry secret markers only when the server is defined there (or in the file `OPENCODE_CONFIG` names, outside the project) and its command launches the `bin/cli.js` of this same zn-gate installation; a `secrets` server defined in a project's `opencode.json` or in `OPENCODE_CONFIG_CONTENT`, or one that runs another copy of zn-gate, is checked like any other MCP server, and a project file that uses the name also withdraws the trust from your own entry. A project plugin calls `zn` from the `PATH`, so everyone who uses the project needs zn on their `PATH`.

3. **Restart OpenCode.** OpenCode loads the plugin files in the plugins folder when it starts.

Once it works, OpenCode's agent is blocked from reading `.env` files with real values and common credential files, a secret zn-gate recognizes in your chat message is blocked before it is sent (OpenCode shows it as an error), secrets it recognizes are removed from shell output and file contents, and commands that need a stored secret are put through `zn run`.

<!-- markdownlint-disable-next-line MD029 -->
4. **If the agent says it cannot read your `.env` file** (optional): run `zn unlock` (it creates your local vault the first time), then `zn env shadow .env`. Your `.env` then holds markers instead of real values, and zn-gate fills the values in only for commands you allow.

To undo it: `zn hooks uninstall opencode`.

## What zn-gate protects in OpenCode, and what it does not

| | In OpenCode |
| - | - |
| Blocks reads of `.env` files with values, credential files (`~/.aws/credentials`, `~/.ssh/id_*`…) and `~/.zn` | Yes, for file reads and shell commands |
| Removes secrets from shell output and file contents | Yes (the tool result is rewritten in place) |
| Removes secrets from MCP tool results | Yes |
| Blocks a secret pasted into the chat | Yes (OpenCode shows it as an error) |
| Wraps a command that needs a stored secret in `zn run` | Yes (the model sees the wrapped command, including the local paths of `node` and zn — no secret value) |
| Checks a patch (`apply_patch`) | Yes: every file the patch touches is checked; a patch over 100 KB is blocked, like any long shell command |
| A change zn would ask you about | Blocked, with the way to approve it (OpenCode cannot show a question) |
| Settings that turn zn's hooks off with no sign in the agent | None in OpenCode's documentation (checked 2026-10-17) |

**Not covered:** zn never restores detected values into the arguments of a call, because OpenCode keeps the arguments it ran with in the session, where the model can read them. Live output that OpenCode stores while a command runs stays in its local database, out of the hook's reach. And as in every agent: a secret printed by a shell command, or written in a file the agent reads that is not blocked, reaches the model. Keep secrets in zn-gate's vault (`zn unlock`, then `zn env shadow .env`) so your files hold markers instead of real values: see [Scrubber](https://usezn.com/docs/zn-gate/scrubber/). Hooks are a guardrail, not a sandbox.

The OpenCode desktop app has not been tested end to end yet; the CLI has (OpenCode 1.19.3 and 2.6.1). Details and how each agent compares: [compat.md](../compat.md).

## Technical reference

### The plugin

The plugin file written by `zn hooks install opencode` sends each event to zn's hook runner on stdin and applies the answer:

- `deny`: the call or the message is blocked.
- `args`: the arguments are replaced in place (only rewrites that add no secret value: a command that needs a stored secret is wrapped in `zn run`).
- `output`: the tool output is replaced in place.
- `none`: nothing changes.

If the runner cannot be started, times out or answers something the plugin does not understand, the plugin fails closed: the tool call is blocked, the message is not sent and the tool output is withheld, for user and project installs alike. The block says so in plain words and names the repair step: run `zn-gate check` in a terminal, then `zn hooks install opencode`. The plugin waits 20 seconds for the runner. A project plugin blocks by itself when `zn` cannot start (for a teammate who cloned the project without zn-gate); a user install names the `node` and runner paths of the install that wrote it.

### The events

The names below are OpenCode 1.x's. On OpenCode 2.x the same checks run on `ctx.tool.hook("execute.before")`, `ctx.tool.hook("execute.after")` and `ctx.session.hook("prompt")` (see [OpenCode 2.x](#opencode-2x)).

- `tool.execute.before`: the call is checked before it runs. Reads of secret files are blocked, and a question zn would ask is a deny with the way to approve it (OpenCode cannot show a question). The arguments of MCP tool calls are checked too, as for Claude Code and Cursor: a placeholder or a secret value in a call to another MCP server is blocked, and personal data goes through the same check (it follows the egress setting; where zn would ask, OpenCode shows a block). Only the `secrets` server that zn installs may carry placeholders.
- Built-in tools that send data out are checked before they run. `webfetch` gets the same request check as Claude Code's WebFetch: a placeholder or a secret value in the URL is blocked, and personal data follows the egress setting. `websearch` and `codesearch` are checked on their query like a call to a third-party MCP server. `task` (starts a subagent) and `question` (asks you) are not checked as outbound: they make no network request, their text goes only to the model provider you already use, and whatever a subagent then runs goes through the checks of the tool that runs it. A secret value you paste into a `task` prompt or a `question` is therefore not blocked by this check.
- `tool.execute.after`: secret values are replaced with `__ZN_` tokens in the output the model sees — the plain output, MCP tool results, and the preview OpenCode keeps in its local database. Output that OpenCode stored while the command was still running was written before the hook ran and is out of its reach.
- `chat.message`: the message is checked before it is stored and sent.

### Commands on Windows

On Windows, OpenCode's command tool runs in PowerShell unless the `SHELL` environment variable names another shell (measured with OpenCode 1.19.3 on Windows Server 2022: with `SHELL` unset it used PowerShell, and with `SHELL` set to Git Bash it used Git Bash). zn follows the same rule. When `SHELL` is unset, or names anything other than a bash-like shell (`bash`, `sh`, `zsh`), zn checks and wraps the command as PowerShell, the way it does for Claude Code's PowerShell tool: the command must be one program with plain arguments (no pipeline, variable or script block), and zn says so when it is not. When `SHELL` names a bash-like shell, such as Git Bash, commands are wrapped for bash as before. On macOS and Linux only an explicit `powershell` or `pwsh` in `SHELL` selects the PowerShell form. The plugin sends zn only the shell's program name (never its path) and the platform.

In our end-to-end run on Windows Server 2022 with OpenCode 1.19.3, with PowerShell a command with a marker failed instead of running — the wrapping was written for bash only then; the PowerShell wrapping added since is covered by unit tests but has not been re-run end to end. With Git Bash (`SHELL` set) it ran.

## Verify

Run `npx -y zn-gate check` in your own terminal. It makes a temporary folder with a fake `.env` file and an ordinary file, asks zn's hook to let the agent read each one, and reports whether the hook blocked the `.env` file and allowed the other. Nothing is sent over the network and no setting changes. See [Check that it works](../check.md).

For OpenCode, this checks zn's rules — the hook runner the plugin drives. The plugin itself runs inside OpenCode, and `zn-gate check` does not open OpenCode or start a session. If OpenCode is installed, check only runs `opencode --version` to read its version, and prints that version in its report. We ran OpenCode end to end with the agent itself, with 0 secret values sent to the model provider; OpenCode 1.19.3 also ran end to end on Windows Server 2022. The same run on OpenCode 2.6.1 passed too (see [OpenCode 2.x](#opencode-2x)). See [Agent compatibility](../compat.md).

## Uninstall

In your own terminal:

```bash
zn hooks uninstall opencode
```

If you installed the plugin for one project only, add `--project` and run it from that project's folder. Uninstall removes the plugin file zn wrote. To remove everything at once, run `npx -y zn-gate uninstall`. See [Remove zn-gate](../uninstall.md).

## Troubleshooting

- **`node: command not found`, or Node.js is too old** (zn-gate needs 18 or later): see [Node.js is too old](../troubleshooting.md#1-nodejs-is-too-old) and [`npx: command not found`](../troubleshooting.md#2-npx-command-not-found).
- **A blocked call says the hook could not be started:** run `zn-gate check` in a terminal, then `zn hooks install opencode`.
- **A command is blocked with a note that it must be one program with plain arguments** (Windows PowerShell): the PowerShell wrapping covers only simple commands — no pipeline, variable or script block (see [Commands on Windows](#commands-on-windows) above).
- **"running scripts is disabled on this system" on Windows:** see [the PowerShell message](../troubleshooting.md#3-running-scripts-is-disabled-on-this-system-windows).

All messages: [Troubleshooting](../troubleshooting.md).

## OpenCode 2.x

- **Tested:** OpenCode 2.6.1 and OpenCode 1.19.3, on 17 December 2026, each installed from OpenCode's own sources (`curl -fsSL https://opencode.ai/v2/install | bash` for 2.x, the `opencode-ai` npm package for 1.x) on a throw-away Linux machine, headless, against a scripted model provider with fake values (no real key or model). The same seven steps ran on both (read a `.env` and a config file, write a file, run an allowed and a refused `zn run` command, read a credentials file, read the config again) plus a message with a pasted fake key. **0 secret values were sent to the provider on either version.** The results are in [`bench/e2e/opencode-2/`](../../bench/e2e/opencode-2/).
- **How the plugin works on 2.x:** OpenCode 2.x loads a plugin file that default-exports `{ id, setup(ctx) }`. zn's file registers its checks there with `ctx.tool.hook("execute.before", ...)`, `ctx.tool.hook("execute.after", ...)` and `ctx.session.hook("prompt", ...)`, the replacements for `tool.execute.before`, `tool.execute.after` and `chat.message` in OpenCode's migration table (<https://opencode.ai/docs/build/plugins/migrate-v1>). The same file also default-exports `server`, which OpenCode 1.18.29 and later runs; the migration guide says "V1 object entrypoints work in OpenCode `1.18.29` and newer". The rules and what they block are the same on both.
- **What OpenCode's pages say, and what we measured:** the plugin pages say a tool hook can "Inspect or replace tool input before execution" and "Inspect successful results or failures after execution", and that "Prompt hooks transform input and do not expose a typed rejection API" and "If a hook fails or is interrupted, OpenCode does not admit the prompt" (<https://opencode.ai/docs/build/plugins/server>). They do not show how to block a tool call. On 2.6.1, a hook that throws an error blocks the call and OpenCode hands the error message to the model as the tool's result, and a prompt hook that throws stops the message before any request reaches the provider (OpenCode shows it as `UnexpectedStatus: 500`). zn relies on those two measured behaviours; if a later OpenCode changes them, `zn-gate check` cannot see it (it does not start OpenCode), so keep an eye on the version.
- **Names that changed in 2.x** (read from the tools OpenCode offered the model): the command tool is `shell` (1.x: `bash`), the file tools take `path` (1.x: `filePath`), and the subagent tool is `subagent` (1.x: `task`). The plugin passes zn the 1.x tool names (`bash`, `task`) and leaves the arguments as OpenCode 2.x names them (`path` for files; zn reads both `path` and `filePath`), so the rules are unchanged. OpenCode 2.x also has an `execute` tool that runs code. zn checks every text of an `execute` call that holds code (`command`, `code`, `script` and `source`), each with its rules for `bash` commands (protected files, destructive commands, secret values), and blocks the call if any of them is blocked. It also blocks an `execute` call with no code it can read, or with an argument it does not know (other than `language`, `description`, `workdir`, `cwd`, `timeout`, numbers and true/false values), and never rewrites the call. It is a check of the text, not of what the code does when it runs: code that builds a path or a command at run time is not seen.
- **Files attached to a message:** OpenCode 2.x reads attached files after its prompt hook, so zn checks each of them there and stops the message when one is refused. The path is checked like a file the agent reads (a `.env` with values, a key file), then the content is scanned, and so are the name and the description. Text over 1 MB, a PDF, an archive and any other binary file are refused, because zn cannot check them, and so is an address other than `file:` or `data:`. **Images are sent without a check** (PNG, JPEG, GIF, WebP, BMP, HEIC and AVIF, recognized by their content): zn does not read the text in a picture. For a folder OpenCode sends the names of the files in it, not their content, so zn scans those names. The text of a skill you pick in the message is not checked. On 24 December 2026 we sent such messages to OpenCode 2.6.1 with fake values: a `.env`, a JSON file, an inline text and a folder with a key in a file name, and a PDF stopped the message before any request reached the provider; a source file, an image and a folder were sent ([results](../../bench/e2e/opencode-2/attachments.txt)).
- **The folder of a session:** one OpenCode process can hold sessions in several folders. zn asks OpenCode for the folder of the session on every event and checks relative paths from there. If OpenCode does not give one, the tool call is blocked, the output is withheld and the message is not sent.
- **Tool results and failed calls:** secret values are replaced with `__ZN_` tokens in a tool's result, and also in the error message of a call that failed, which can hold what the command printed. If zn cannot check that text, it is withheld.
- **If the plugin cannot start:** when OpenCode gives the plugin a context without the tool and session hooks it needs, the plugin does not start silently without its checks: it writes an error to standard error and stops with that error, so OpenCode reports the plugin as failed. If the tool hook is there but the session hook is not, every tool call is blocked with the same message. Run `zn-gate check`, then `zn hooks install opencode` again.
- **Local copies, as on 1.x:** the live output of a running command stays in OpenCode's own files on your machine, and on 2.6.1 OpenCode's own log also kept the text of the message that zn stopped. Neither goes to the model provider.
- **If you upgrade OpenCode:** run `zn-gate check`. It reads the version of OpenCode on your machine and, for OpenCode 2.x with a plugin that has no 2.x hooks, says the plugin does not run and gives the repair step.
- **Configuration:** OpenCode 2.x keeps MCP servers under `mcp.servers`; zn reads both shapes (see the install step above).

## OpenCode documentation

- Plugins: <https://opencode.ai/docs/plugins> and, for OpenCode 2.x, <https://opencode.ai/docs/build/plugins> and <https://opencode.ai/docs/build/plugins/server>
- Plugins written for OpenCode 1.x: <https://opencode.ai/docs/build/plugins/migrate-v1>
- MCP servers: <https://opencode.ai/docs/mcp-servers>
