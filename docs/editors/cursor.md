# Cursor

Set up zn-gate in Cursor in two minutes, then the technical details: the MCP server, the hooks that block secret reads and scrub MCP output, and what Cursor does not let zn-gate cover.

There is no zn-gate plugin for Cursor since zn-gate 1.14.0: use `zn hooks install cursor` below. The plugin's hooks started `node` by name, so an absolute `PATH` entry that points into the project (its `node_modules/.bin`, a folder added by direnv) could run a `node` of the project's own in place of the real one, and Cursor has no hook setting that names the program by its full path on macOS and Linux and still works on Windows. If you added the zn-gate plugin in Cursor, remove it there (Customize) and run `zn hooks install cursor`: Cursor's documentation does not say what happens to an installed plugin that is no longer in its repository.

## At a glance

With the hooks from `zn hooks install cursor`:

| What Cursor's agent does | Result |
| --- | --- |
| Reads a `.env` file that holds real values, with a file read or with `cat .env` | Blocked |
| Reads `~/.aws/credentials` or `~/.ssh/id_ed25519` | Blocked |
| Sends a chat message with a secret zn-gate recognizes pasted in it | Blocked before it is sent |
| Gets an MCP tool result with a secret zn-gate recognizes in it | The secret is removed |
| Calls an MCP tool with a secret value in its arguments | Blocked (from 1.7.0) |
| Runs a shell command that prints a secret, or reads a file that is not blocked | **Not covered:** Cursor does not let hooks change shell output or file contents |
| Runs in the Cursor CLI (`cursor-agent`) | **Not covered:** its hook support is not documented |

The full table is in [What zn-gate protects in Cursor, and what it does not](#what-zn-gate-protects-in-cursor-and-what-it-does-not), and every limit is listed in [Known limits](#known-limits).

## Install (no coding needed)

1. **Check that Node.js is installed.** In Cursor, open **Terminal → New Terminal**, paste `node --version` and press Enter. If you see a version number, go on. Node.js 22 LTS is recommended; 18 or later works for the hooks and the CLI, and the Claude Code plugin needs 20.19 or later. If you see "command not found", install the **LTS** version from [nodejs.org](https://nodejs.org/), then close and reopen Cursor.
2. **Install zn-gate and turn on its protection for Cursor.** Paste each line in the same terminal and press Enter after each one:

   ```bash
   npm install -g zn-gate
   zn hooks install cursor
   ```

   On a Mac, if you see `EACCES`, follow npm's guide to [fixing permission errors](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally/). On Windows, if PowerShell says running scripts is disabled, type `zn.cmd hooks install cursor` instead. That workaround was verified on Windows Server 2022 (PowerShell 5.1, with the execution policy set to Restricted, which is the default on Windows 10 and 11).
3. **Restart Cursor.**

Status: we have not run these steps end to end in Cursor yet (Cursor has no command-line mode with hooks that we can test automatically). Windows: on 27 November 2026, with zn-gate 1.18.0 and npm 11.20, the install steps (install, hook install, check, unlock, env shadow, uninstall) ran end to end on Windows Server 2022 (PowerShell 5.1) using the `.cmd` forms (`npm.cmd`, `zn.cmd`, `zn-gate.cmd`), and the hooks were run with test events and blocked reads of `.env` files. The Cursor app itself is not yet tested on Windows.

Once it works, Cursor's agent is blocked from reading `.env` files with real values and common credential files (file reads and most shell commands), a secret zn-gate recognizes in your chat message is blocked before it is sent, and secrets it recognizes are removed from MCP tool results.

<!-- markdownlint-disable-next-line MD029 -->
4. **If the agent says it cannot read your `.env` file** (optional): run `zn unlock` (it creates your local vault the first time), then `zn env shadow .env`. Your `.env` then holds markers instead of real values, and zn-gate fills the values in only for commands you allow.

To undo it: `zn hooks uninstall cursor`.

## What zn-gate protects in Cursor, and what it does not

| | In Cursor |
| - | - |
| Blocks reads of `.env` files with values, credential files (`~/.aws/credentials`, `~/.ssh/id_*`…) and `~/.zn` | Yes, for file reads and shell commands |
| Removes secrets from MCP tool results | Yes |
| Blocks secrets sent in MCP tool arguments | Yes, from 1.7.0 |
| Blocks a secret pasted into the chat | Yes |
| Removes secrets from shell output and file contents | **No.** Cursor does not let hooks change them |
| Checks your other MCP servers for prompt injection | Yes, if you wrap them (below) |
| Cursor CLI (`cursor-agent`) | Not covered: its hook support is not documented |

**Not covered:** a secret printed by a shell command, or written in a file the agent reads that is not blocked, reaches the model. Keep secrets in zn-gate's vault (`zn unlock`, then `zn env shadow .env`) so your files hold markers instead of real values: see [Scrubber](https://usezn.com/docs/zn-gate/scrubber/). Hooks are a guardrail, not a sandbox.

## Known limits

These limits are stated on this page and in [compat.md](../compat.md):

- Cursor does not let hooks change shell output or file contents, so zn-gate cannot remove secrets from them. A secret printed by a shell command, or in a file the agent reads that is not blocked, reaches the model.
- `postToolUse` replaces the output of MCP tools only.
- Support is best effort: Cursor does not document the input of every tool, so `preToolUse` checks writes and deletes as well as it can. A write whose file cannot be read is refused.
- A Grep without a `path` searches the whole workspace, so files that zn would shadow or refuse can be found that way. zn does not filter those results.
- A secret written inside inline code is checked only where zn can read the path as a word.
- Only `beforeReadFile` and `beforeSubmitPrompt` fail closed. If the hook for an MCP call, a shell command or `preToolUse` crashes or times out, the call runs unchecked.
- `preToolUse` and the MCP hook do not enforce `ask`: a call zn would ask about is blocked there, with the reason and how to approve it.
- MCP arguments over 1 MB are denied, because zn cannot check them.
- The Cursor CLI (`cursor-agent`) is not covered: its hook support is not documented.
- There is no end-to-end run in Cursor, because Cursor has no command-line mode with hooks to drive. The Cursor app is not tested end to end. On Windows, the install steps ran end to end (see Status above); the Cursor app itself was not run there.

## Technical reference

### zn-gate as an MCP server

One click: open this link in your browser and Cursor asks you to confirm. Checked on 8 December 2026: the link has the form `cursor://anysphere.cursor-deeplink/mcp/install?name=NAME&config=BASE64`, and the `config` value decodes to `{"command":"npx","args":["-y","zn-gate","mcp"]}`, the same server as the JSON below. Not checked: opening the link in the Cursor app. Cursor's own documentation pages could not be read on that date (their addresses now redirect to another company's site), so the link format was matched against a third-party page that uses the same scheme, not against Cursor's documentation.

```text
cursor://anysphere.cursor-deeplink/mcp/install?name=zn-gate&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInpuLWdhdGUiLCJtY3AiXX0%3D
```

Or add it by hand to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{ "mcpServers": { "zn-gate": { "command": "npx", "args": ["-y", "zn-gate", "mcp"] } } }
```

The agent can then call `analyze_prompt`, `check_tool_call`, `check_tool_result` and `zn_status`. The agent decides when to call them, so on its own this is not automatic protection; the hooks above are.

### Check the output of your other MCP servers

```bash
npx -y zn-gate init --dry-run    # shows what would change
npx -y zn-gate init --wrap-mcp  # wraps each local server with zn-gate shield (a backup is written first)
```

Every result of a wrapped server is checked for prompt injection, and secrets zn-gate recognizes are removed, before the agent sees it. `npx -y zn-gate init --revert` restores the backup.

### The hooks

`zn hooks install cursor` writes Cursor's `hooks.json` (zn-gate 1.5 and later, npm):

- `beforeMCPExecution` denies an MCP call whose arguments carry a secret value or a `__ZN_` marker, unless it goes to zn's `secrets` server (from 1.7.0; run `zn hooks install cursor` again to add it).
- `beforeReadFile` and `beforeSubmitPrompt` fail closed: if the hook crashes or times out, the read or the prompt is blocked. If the Node.js zn-gate was installed with is gone, a small launcher script (`~/.zn/hooks/zn-hook-cursor.sh`) blocks shell commands, MCP calls, file reads and prompts instead of letting them run; `zn-gate check` reports it, and `npm install -g zn-gate` then `zn hooks install cursor` fixes it.
- `beforeShellExecution` blocks commands that read secret files and refuses a `__ZN_` marker in a command's arguments and points the agent to `zn run --secrets` for commands that need a secret.
- `postToolUse` removes secrets from MCP tool output (the only output Cursor lets a hook change).
- `preToolUse` checks writes and deletes on a best-effort basis: Cursor does not document the input of every tool.

Per-agent details and how each agent compares: [compat.md](../compat.md).

## Verify

Run `npx -y zn-gate check` in your own terminal. It makes a temporary folder with a fake `.env` file and an ordinary file, asks zn's hook to let the agent read each one, and reports whether the Cursor hook blocked the `.env` file and allowed the other. Nothing is sent over the network and no setting changes. See [Check that it works](../check.md).

This checks the hooks. To check the MCP server too, restart Cursor and ask the agent to call `zn_status`.

## Uninstall

In your own terminal, in this order (the same order `npx -y zn-gate uninstall` uses):

1. If you ran `npx -y zn-gate init --wrap-mcp`, put back the MCP settings files first: `npx -y zn-gate init --revert`. Do this before the next step: a saved copy put back after the hooks are removed could bring the zn-gate server back.
2. Remove the hooks:

   ```bash
   zn hooks uninstall cursor
   ```

   If you installed the hooks for one project only, add `--project` and run it from that project's folder. A backup of the settings file is written first.

3. If you added the `zn-gate` MCP server by hand, delete its entry from the MCP settings file you edited in Install, then restart Cursor. See [Remove zn-gate](../uninstall.md).

## Troubleshooting

- **`node: command not found`, or Node.js is too old** (zn-gate needs 18 or later): see [Node.js is too old](../troubleshooting.md#1-nodejs-is-too-old) and [`npx: command not found`](../troubleshooting.md#2-npx-command-not-found).
- **"running scripts is disabled on this system" on Windows:** see [the PowerShell message](../troubleshooting.md#3-running-scripts-is-disabled-on-this-system-windows).
- **The zn-gate tools do not appear in Cursor:** check that the settings file is valid and that the `zn-gate` entry sits inside the existing server section, then restart Cursor.
- **A command says it needs you at your own terminal:** see [It needs you at your own terminal](../troubleshooting.md#4-it-needs-you-at-your-own-terminal).

All messages: [Troubleshooting](../troubleshooting.md).

## Cursor documentation

- MCP: <https://cursor.com/docs/mcp>
- MCP install links: <https://cursor.com/docs/mcp/install-links>
- Hooks: <https://cursor.com/docs/hooks>
