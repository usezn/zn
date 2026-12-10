# Windsurf (Devin Desktop)

Set up zn-gate in Windsurf (Devin Desktop, Cascade) in two minutes: add it as an MCP server, and what zn-gate does not cover there yet.

## Install (no coding needed)

1. **Check that Node.js is installed.** Open a terminal (in most editors: menu **Terminal → New Terminal**; or your computer's Terminal app), type `node --version` and press Enter. If you see a version number, go on. Node.js 22 LTS is recommended; 18 or later works for the hooks and the CLI, and the Claude Code plugin needs 20.19 or later. If you see "command not found", install the **LTS** version from [nodejs.org](https://nodejs.org/) and restart Windsurf.
2. Open the MCP configuration file: on macOS and Linux `~/.config/devin/mcp_config.json`, on Windows `%APPDATA%\devin\mcp_config.json`. If it does not exist, create it. (`~` is your user folder. Older Windsurf versions used `~/.codeium/windsurf/mcp_config.json`, not verified.)
3. Paste this:

   ```json
   {
     "mcpServers": {
       "zn-gate": {
         "command": "npx",
         "args": [
           "-y",
           "zn-gate",
           "mcp"
         ]
       }
     }
   }
   ```

   If the file already has a `"mcpServers"` section, add only the `"zn-gate": {...}` part inside it.
4. Save the file and refresh the MCP servers in the Cascade panel (or restart the app).

Status: checked on 2026-12-10 against the Windsurf (Devin Desktop) documentation at docs.devin.ai/desktop/devin-local/customizations: the user file `~/.config/devin/mcp_config.json` and the `stdio` transport match. The server itself was run with `npx -y zn-gate mcp` and a scripted stdio client: it answered `initialize` and `tools/list` and listed its four tools. Not checked: the `mcpServers` key name and the Windows path (that page shows neither), and the server inside Windsurf, which we have not run.

## What zn-gate protects in Windsurf, and what it does not

In Windsurf, zn-gate works as an **MCP server**: the agent can ask it to check a prompt, a tool call or a tool result (`analyze_prompt`, `check_tool_call`, `check_tool_result`). The agent decides when to call these tools, so on its own this is not automatic protection.

| | In Windsurf |
| - | - |
| zn-gate's checks available to the agent (MCP) | Yes |
| Your other MCP servers checked for prompt injection and secrets | Yes, if you wrap them (below) |
| Blocks reads of `.env` and credential files | **No** |
| Removes secrets from shell output and file contents | **No** |
| Blocks a secret pasted into the chat | **No** |

Cascade has hooks: `pre_mcp_tool_use`, `pre_run_command` and `pre_read_code` can block an action (exit code 2), but its documentation does not describe a way for hooks to change a tool's output, and zn-gate does not install hooks for Cascade yet. So in Windsurf zn-gate does not block reads of your `.env` or credential files and does not remove secrets from shell output or file contents. If you need that today, use zn-gate with Claude Code, Codex CLI, Cursor or OpenCode: see [compat.md](../compat.md).

## Technical reference

### Where the configuration lives

macOS and Linux: `~/.config/devin/mcp_config.json`. Windows: `%APPDATA%\devin\mcp_config.json`.

### Check the output of your other MCP servers

To check the output of the other MCP servers you use in Windsurf, start each local server through zn-gate: replace its command with `npx` and put `-y zn-gate shield --` in front of its original command and arguments. For example, a server started with `uvx mcp-server-fetch` becomes:

```json
{
  "mcpServers": {
    "fetch": {
      "command": "npx",
      "args": [
        "-y",
        "zn-gate",
        "shield",
        "--",
        "uvx",
        "mcp-server-fetch"
      ]
    }
  }
}
```

Every result of that server is then checked for prompt injection, and secrets zn-gate recognizes are removed, before the agent sees it. `zn-gate init --wrap-mcp`, which does this automatically for Claude Desktop, Claude Code, Cursor, Codex, OpenCode and Antigravity, does not edit Windsurf's settings.

## Verify

Restart Windsurf, then ask the agent to call `zn_status` (or look for the zn-gate tools `analyze_prompt`, `check_tool_call` and `check_tool_result` in the editor's list of MCP tools). If they are listed, the server is running.

`npx -y zn-gate check` does not test this setup: it checks hooks, and zn-gate does not install hooks for Windsurf yet. See [Check that it works](../check.md).

### What `status` and `check` tell you

Both commands are described in [Check that it works](../check.md). Run them in a terminal, not in Windsurf:

```bash
npx -y zn-gate status
npx -y zn-gate check
```

- `zn-gate status` shows the active detection engine, whether the optional cloud check is on, and whether a key was saved by `zn-gate connect` (never the key itself). It does not show whether Windsurf started the zn-gate MCP server.
- `zn-gate check` tests the hooks of the agents it knows. Windsurf is not one of them, so a line for another agent such as Claude Code or Cursor says nothing about Windsurf. For Windsurf, use the `zn_status` call or the tool list above.

## Uninstall

Open the settings file you edited in Install, delete the `zn-gate` entry (and any wrapper you added around another MCP server with `zn-gate shield`, putting back its original command), save the file and restart Windsurf. No other part of zn-gate is installed by these steps, and none of this changes your code. To remove the program itself, run `npm uninstall -g zn-gate` if you installed it globally. See [Remove zn-gate](../uninstall.md).

## Troubleshooting

- **`node: command not found`, or Node.js is too old** (zn-gate needs 18 or later): see [Node.js is too old](../troubleshooting.md#1-nodejs-is-too-old) and [`npx: command not found`](../troubleshooting.md#2-npx-command-not-found).
- **"running scripts is disabled on this system" on Windows:** see [the PowerShell message](../troubleshooting.md#3-running-scripts-is-disabled-on-this-system-windows).
- **The zn-gate tools do not appear in Windsurf:** check that the settings file is valid and that the `zn-gate` entry sits inside the existing server section, then restart Windsurf.
- **A command says it needs you at your own terminal:** see [It needs you at your own terminal](../troubleshooting.md#4-it-needs-you-at-your-own-terminal).

All messages: [Troubleshooting](../troubleshooting.md).

## Windsurf documentation

- MCP in Cascade: <https://docs.devin.ai/desktop/devin-local/customizations>
- Cascade hooks: <https://docs.devin.ai/desktop/devin-local/customizations>

## Related pages

- [Check that it works](../check.md): what `zn-gate check` tests, and why it does not test this Windsurf setup.
- [Remove zn-gate](../uninstall.md): the one-step uninstall and how to remove zn-gate piece by piece.
- [Troubleshooting](../troubleshooting.md): the messages people most often meet, and what to do about each.
- [Install, verify and uninstall by agent](../by-agent.md): a short list of steps for each supported agent.
