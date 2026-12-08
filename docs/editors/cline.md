# Cline

Set up zn-gate in Cline in two minutes: add it as an MCP server, and what zn-gate does not cover there.

## Before you start

You need three things:

1. **Node.js 18 or later**, which includes `npx`. Node.js 22 LTS is recommended. Step 1 below shows how to check.
2. **Cline installed** in your editor, with its **MCP Servers** panel. This page does not name a minimum Cline or editor version.
3. **A terminal**: in most editors, menu **Terminal → New Terminal**; or your computer's Terminal app.

## Install (no coding needed)

1. **Check that Node.js is installed.** Open a terminal (in most editors: menu **Terminal → New Terminal**; or your computer's Terminal app), type `node --version` and press Enter. If you see a version number, go on. Node.js 22 LTS is recommended; 18 or later works for the hooks and the CLI, and the Claude Code plugin needs 20.19 or later. If you see "command not found", install the **LTS** version from [nodejs.org](https://nodejs.org/) and restart VS Code (or your editor).
2. In the Cline panel, click the **MCP Servers** icon, open the **Configure** tab and click **Configure MCP Servers**. Cline opens its settings file.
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
         ],
         "disabled": false,
         "autoApprove": []
       }
     }
   }
   ```

   If the file already has a `"mcpServers"` section, add only the `"zn-gate": {...}` part inside it.
4. Save the file. The `zn-gate` server appears in Cline's list of MCP servers.

Status: checked on 8 December 2026 against Cline's current MCP page (<https://docs.cline.bot/mcp/mcp-overview>). What was checked: the **MCP Servers** icon, **Configure** tab and **Configure MCP Servers** button, the `mcpServers` key with `command`, `args`, `disabled` and `autoApprove`, and the Cline CLI settings path; the JSON above parses as valid JSON with only those keys. What was not checked: we did not run this in Cline, so the server list, the restart and the tools appearing are not tested by us. Cline's documentation does not say where the extension's settings file is stored (it only says the button opens it), and its hooks page sends readers to the SDK plugins page, so "no hooks for the extension" is what we found, not something the documentation states.

## What zn-gate protects in Cline, and what it does not

In Cline, zn-gate works as an **MCP server**: the agent can ask it to check a prompt, a tool call or a tool result (`analyze_prompt`, `check_tool_call`, `check_tool_result`). The agent decides when to call these tools, so on its own this is not automatic protection.

| | In Cline |
| - | - |
| zn-gate's checks available to the agent (MCP) | Yes |
| Your other MCP servers checked for prompt injection and secrets | Yes, if you wrap them (below) |
| Blocks reads of `.env` and credential files | **No** |
| Removes secrets from shell output and file contents | **No** |
| Blocks a secret pasted into the chat | **No** |

We found no hooks in the Cline extension's documentation that zn-gate could use (hooks are documented for the Cline SDK only), and zn-gate does not install any for Cline. So in Cline zn-gate does not block reads of your `.env` or credential files and does not remove secrets from shell output or file contents. If you need that today, use zn-gate with Claude Code, Codex CLI, Cursor or OpenCode: see [compat.md](../compat.md).

### Cline and Continue side by side

This is what the [Continue page](continue.md) and this page each say is covered.

| | Cline | Continue |
| - | - | - |
| zn-gate's checks available to the agent (MCP) | Yes | Yes |
| Your other MCP servers checked for prompt injection and secrets | Yes, if you wrap them | Yes, if you wrap them |
| Blocks reads of `.env` and credential files | No | No |
| Removes secrets from shell output and file contents | No | No |
| Blocks a secret pasted into the chat | No | No |
| Edited by `zn-gate init --wrap-mcp` | No | No |

## Technical reference

### Where the configuration lives

The file opened by **Configure MCP Servers** (Cline CLI: `~/.cline/data/settings/cline_mcp_settings.json`).

### Check the output of your other MCP servers

To check the output of the other MCP servers you use in Cline, start each local server through zn-gate: replace its command with `npx` and put `-y zn-gate shield --` in front of its original command and arguments. For example, a server started with `uvx mcp-server-fetch` becomes:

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

Every result of that server is then checked for prompt injection, and secrets zn-gate recognizes are removed, before the agent sees it. `zn-gate init --wrap-mcp`, which does this automatically for Claude Desktop, Claude Code, Cursor, Codex, OpenCode and Antigravity, does not edit Cline's settings.

## Verify

Restart Cline, then ask the agent to call `zn_status` (or look for the zn-gate tools `analyze_prompt`, `check_tool_call` and `check_tool_result` in the editor's list of MCP tools). If they are listed, the server is running.

`npx -y zn-gate check` does not test this setup: it checks hooks, and zn-gate does not install hooks for Cline yet. See [Check that it works](../check.md).

## Uninstall

Open the settings file you edited in Install, delete the `zn-gate` entry (and any wrapper you added around another MCP server with `zn-gate shield`, putting back its original command), save the file and restart Cline. No other part of zn-gate is installed by these steps, and none of this changes your code. To remove the program itself, run `npm uninstall -g zn-gate` if you installed it globally. See [Remove zn-gate](../uninstall.md).

## Troubleshooting

- **`node: command not found`, or Node.js is too old** (zn-gate needs 18 or later): see [Node.js is too old](../troubleshooting.md#1-nodejs-is-too-old) and [`npx: command not found`](../troubleshooting.md#2-npx-command-not-found).
- **"running scripts is disabled on this system" on Windows:** see [the PowerShell message](../troubleshooting.md#3-running-scripts-is-disabled-on-this-system-windows).
- **The zn-gate tools do not appear in Cline:** check that the settings file is valid and that the `zn-gate` entry sits inside the existing server section, then restart Cline.
- **A command says it needs you at your own terminal:** see [It needs you at your own terminal](../troubleshooting.md#4-it-needs-you-at-your-own-terminal).

All messages: [Troubleshooting](../troubleshooting.md).

## Cline documentation

- Adding MCP servers in Cline: <https://docs.cline.bot/mcp/mcp-overview>
