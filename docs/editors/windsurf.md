# Windsurf (Devin Desktop)

Set up zn-gate in Windsurf (Devin Desktop, Cascade) in two minutes: add it as an MCP server, and what zn-gate does not cover there yet.

## Install (no coding needed)

1. **Check that Node.js is installed.** Open a terminal (in most editors: menu **Terminal → New Terminal**; or your computer's Terminal app), type `node --version` and press Enter. If you see a version number, go on. Node.js 22 LTS is recommended; 18 or later works for the hooks and the CLI, and the Claude Code plugin needs 20.19 or later. If you see "command not found", install the **LTS** version from [nodejs.org](https://nodejs.org/) and restart Windsurf.
2. Open the MCP configuration file: on macOS and Linux `~/.config/devin/mcp_config.json`, on Windows `%APPDATA%\devin\mcp_config.json`. If it does not exist, create it. (`~` is your user folder. To use the server in one project only, put the same JSON in `.devin/mcp_config.json` in that project.)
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

Status: checked on 8 December 2026 against the current Windsurf (Devin Desktop) documentation (see the links at the end of this page). What was checked: the user-level file path on macOS, Linux and Windows, the project-level path, and the `mcpServers`, `command`, `args` and `env` keys; the JSON above and the wrapper example below parse as valid JSON with only those keys. What was not checked: we did not load the file in the Windsurf app, so the refresh step and the tools appearing in the Cascade panel are not tested by us. The documentation does not state macOS separately (it gives `~/.config/devin/mcp_config.json` and the Windows path). It does not mention the older `~/.codeium/windsurf/mcp_config.json` location.

## What zn-gate protects in Windsurf, and what it does not

In Windsurf, zn-gate works as an **MCP server**: the agent can ask it to check a prompt, a tool call or a tool result (`analyze_prompt`, `check_tool_call`, `check_tool_result`). The agent decides when to call these tools, so on its own this is not automatic protection.

| | In Windsurf |
| - | - |
| zn-gate's checks available to the agent (MCP) | Yes |
| Your other MCP servers checked for prompt injection and secrets | Yes, if you wrap them (below) |
| Blocks reads of `.env` and credential files | **No** |
| Removes secrets from shell output and file contents | **No** |
| Blocks a secret pasted into the chat | **No** |

Windsurf has hooks (events such as `PreToolUse` and `PostToolUse`): a hook that exits with code 2 blocks the action, and a `PreToolUse` hook can rewrite a tool's input. Its documentation does not describe a way for hooks to change a tool's output, and zn-gate does not install hooks for Windsurf yet. So in Windsurf zn-gate does not block reads of your `.env` or credential files and does not remove secrets from shell output or file contents. If you need that today, use zn-gate with Claude Code, Codex CLI, Cursor or OpenCode: see [compat.md](../compat.md).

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

- Customizations (config file paths): <https://docs.devin.ai/desktop/devin-local/customizations>
- MCP configuration (file format): <https://docs.devin.ai/cli/extensibility/mcp/configuration>
- Hooks (events and exit codes): <https://docs.devin.ai/cli/extensibility/hooks/overview>

## Related pages

- [Check that it works](../check.md): what `zn-gate check` tests, and why it does not test this Windsurf setup.
- [Remove zn-gate](../uninstall.md): the one-step uninstall and how to remove zn-gate piece by piece.
- [Troubleshooting](../troubleshooting.md): the messages people most often meet, and what to do about each.
- [Install, verify and uninstall by agent](../by-agent.md): a short list of steps for each supported agent.
