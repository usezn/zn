# Editors and coding agents

How much zn-gate can protect in each editor and coding agent, and the two-minute setup for each one.

zn-gate protects most where an agent lets it hook into its own tools: there it can block reads of secret files and remove secrets from what the model sees. Where an editor only supports MCP servers, zn-gate offers its checks to the agent and can check your other MCP servers, but it cannot see the agent's own file reads or shell commands.

| Editor or agent | Setup | Blocks reads of `.env` and credential files | Removes secrets from shell output and files | Removes secrets from MCP results | Blocks a secret pasted into the chat | Tested by us |
| - | - | - | - | - | - | - |
| Claude Code | `zn hooks install claude-code` | Yes | Yes | Yes | Yes | Yes, end to end |
| [Codex CLI](codex.md) | `zn hooks install codex`, then trust it in `/hooks` | Yes | Yes (replaces the result) | Yes | Yes | Yes, end to end |
| [OpenCode](opencode.md) | `zn hooks install opencode` | Yes | Yes | Yes | Yes | Yes, end to end |
| [Cursor](cursor.md) | `zn hooks install cursor` | Yes | **No** (Cursor does not allow it) | Yes | Yes | Formats checked; no end-to-end run |
| [GitHub Copilot (CLI experimental, VS Code not tested)](vscode.md) | `zn hooks install copilot` | Yes | Yes (read-type and shell tools) | Only servers you wrap | No | Documented for VS Code, not tested in the app; run end to end with Copilot CLI 1.0.98 |
| [Google Antigravity](antigravity.md) | `zn hooks install antigravity` | Yes | **No** (Antigravity hooks cannot rewrite output) | Only servers you wrap | No | Formats checked; hand-tested on Windows; no automated end-to-end run |
| [ZCode desktop app](zcode.md) | `zn hooks install zcode` | Yes | **No** (ZCode hooks cannot rewrite tool output; zn adds a notice) | Only servers you wrap | Yes (blocked, not cleaned) | Tested end to end on the official ZCode desktop app 3.16.3 on Linux x64 (October 2026). The same checks passed on Windows x64 (Windows Server 2022, same app version), for an administrator and for a standard user, through the agent the app ships; the Windows app window itself was not driven. macOS was not tested. |
| [Windsurf (Devin Desktop)](windsurf.md) | MCP server | No | No | Only servers you wrap | No | Not yet verified |
| [Cline](cline.md) | MCP server | No | No | Only servers you wrap | No | Not yet verified |
| [Zed](zed.md) | MCP server | No | No | Only servers you wrap | No | Not yet verified |
| [JetBrains AI Assistant](jetbrains.md) | MCP server | No | No | Only servers you wrap | No | Not yet verified |
| [Continue](continue.md) | MCP server | No | No | Only servers you wrap | No | Not yet verified |

"Only servers you wrap" means that the results of the MCP servers you start through `zn-gate shield` are checked; each page shows how. The hooks need zn-gate 1.5 or later from npm (`npm install -g zn-gate`). Per-agent details for the hooks: [compat.md](../compat.md).

## Project or user install

Which editor pages describe a user install (all your projects), a project install (one project), or both, and where to read the steps.

| Editor or agent | Project or user install | Page |
| - | - | - |
| Cursor | Both. Hooks: user by default, `--project` for one project. MCP server: `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project). | [cursor.md](cursor.md) |
| VS Code (GitHub Copilot) | Both. User configuration (**MCP: Open User Configuration**), or `.mcp.json` / `.vscode/mcp.json` in one project. | [vscode.md](vscode.md) |
| Google Antigravity | Both. Hooks: `~/.gemini/config/hooks.json` for your user, or `--project` for `.agents/hooks.json`. MCP server: all projects or `.agents/mcp_config.json` for one project. | [antigravity.md](antigravity.md) |
| ZCode desktop app | User only. There is no `--project` install; ZCode's documentation says hooks in a project run only after you click Trust, and we have not tested that. | [zcode.md](zcode.md) |
| Windsurf (Devin Desktop) | User: the MCP configuration file in your user folder. The page describes no project file. | [windsurf.md](windsurf.md) |
| Cline | User: the settings file opened by **Configure MCP Servers**. The page describes no project file. | [cline.md](cline.md) |
| Zed | User: your Zed `settings.json`. The page describes no project file. | [zed.md](zed.md) |
| JetBrains AI Assistant | Both: the MCP settings are global or per project. | [jetbrains.md](jetbrains.md) |
| Continue | Both: your Continue `config.yaml`, or a file in `.continue/mcpServers/` in your project. | [continue.md](continue.md) |

## Experimental hooks

Gemini CLI and Copilot CLI have experimental hook adapters. They are not among the six supported agents (Claude Code, Codex CLI, OpenCode, Cursor, Google Antigravity and the ZCode desktop app) and are less tested. Copilot CLI has a row in the agent table above, marked experimental, because it uses the same hooks as Copilot in VS Code and the GitHub Copilot app; what it covers is there and on [its page](vscode.md). The Gemini CLI adapter blocks reads and writes of secret files by path and shell commands that handle secrets, and stops the agent from editing its own hook or settings files.

Google's announcement says that on June 18, 2026, Gemini CLI would stop serving requests for Google AI Pro and Ultra subscribers and for people using it free through Gemini Code Assist for individuals, and that users should make the transition to Antigravity CLI. Gemini CLI keeps working with zn-gate as an experimental adapter.

| Agent | Setup | What it does not do |
| - | - | - |
| Gemini CLI | `zn hooks install gemini` | Does not change what a tool returns. Its hooks cannot ask for confirmation, so zn blocks what it would ask about and says why. Gemini CLI lets a call run when a hook crashes or times out, so zn blocks it instead (a hook that fails is answered with a block, and zn sets a 15-second timeout on its hook and answers a check still running after 13 seconds with a block). Checked end to end with Gemini CLI 0.64.0. |

Details: [compat.md](../compat.md) (Gemini CLI and GitHub Copilot) and [threat-model.md](../threat-model.md) (Gemini CLI, Copilot and Antigravity).

For GitHub Copilot, the evidence level is: documented, not tested in the VS Code app (see [its page](vscode.md)); a typed prompt cannot be blocked and a hook that times out lets the call through, so zn blocks the call itself at 11 seconds. Windsurf has its own agent hooks, but zn-gate does not install hooks for it yet. For what Antigravity's hooks cover and what they do not, see [its page](antigravity.md); for ZCode, see [its page](zcode.md).

To remove zn-gate from an editor by hand, see [the files zn-gate writes in each editor](remove-by-hand.md).

For Gemini CLI, the full install steps are on [its own page](gemini.md).
