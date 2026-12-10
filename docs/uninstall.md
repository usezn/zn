# Remove zn-gate

You can remove zn-gate in one step, or piece by piece. Either way, run the commands yourself, in your own terminal: zn-gate refuses to uninstall when an AI agent or a script runs it, and your agent is not allowed to run it for you.

None of this changes your code.

## Before you remove it

Check these four things first. Each is explained further down this page.

1. **Run the commands yourself.** Use your own terminal, not your agent: zn-gate refuses to uninstall when an AI agent or a script runs it.
2. **Put back your `.env` values.** If you ran `env shadow`, run `npx -y zn-gate env unshadow .env --backup <name>` before you delete the vault. See [Your `.env` files and the vault](#4-your-env-files-and-the-vault).
3. **Lock the vault.** An unlocked vault is kept, not deleted. Run `zn-gate lock`, then run uninstall again.
4. **Preview the list.** Run `npx -y zn-gate uninstall --dry-run` to see what would be removed without changing anything. Projects where you ran `hooks install --project` with this zn-gate version are recorded in `~/.zn/projects.json` and are listed in the plan; projects set up with an older version are not known, so see [Projects set up before zn recorded them](#projects-set-up-before-zn-recorded-them).

## Projects set up before zn recorded them

zn started recording the projects of `hooks install --project` in a newer version. A project you set up with an older version is not in that list, so `zn-gate uninstall` does not clean it, and it says so at the end. Its hooks stay in the project folder, and once you remove the program (`npm uninstall -g zn-gate`) they block every tool call of the agent in that project. Before the last step, open a terminal in each such project and run `npx -y zn-gate hooks uninstall <agent> --project`. The files to look for are `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`, `.opencode/plugins/zn-gate.js`, `.agents/hooks.json`, `.github/hooks/zn-gate.json` and `.gemini/settings.json`. If you already removed the program, run the command with `npx -y zn-gate` as shown, or delete zn's entries from that file by hand.

## The order: MCP servers, then hooks, the program last

Whichever way you remove zn-gate, follow this order:

1. Wrapped MCP servers (`init --revert`). Do this first: a saved copy put back after the hooks are removed could bring back zn's `secrets` server.
2. The hooks, and for Claude Code the plugin.
3. Your `.env` values (`env unshadow`), then the vault if you want it deleted.
4. The program itself, last: `npm uninstall -g zn-gate`, then `pip uninstall zn-gate` if you also installed the Python package.

If you remove the program first, your agent's settings still point at a command that is gone.

`npx -y zn-gate uninstall` does steps 1 and 2 for you, in that order, after you confirm the list. It also deletes the launcher scripts `~/.zn/hooks/zn-hook-<agent>.sh` that go with your user hooks.

After that, it:

- asks separately whether to delete the vault (the vault part of step 3),
- runs `zn-gate check`,
- prints the program removal as its last line.

It does not:

- edit your `.env` files,
- delete the rest of the `.zn` folder (apart from the launcher scripts, and the vault files if you say yes),
- remove the program.

Those are yours to do:

- Put your `.env` values back if you want them (`env unshadow`).
- Delete the rest of the `.zn` folder if you want it gone.
- Remove the program yourself, last (step 4).

## One step: `zn-gate uninstall`

```bash
npx -y zn-gate uninstall
```

(If you installed zn-gate with `npm install -g zn-gate`, run `zn-gate uninstall`.)

What it does:

1. **It looks first.** It finds what zn-gate set up for your user and for the folder you are in: the Claude Code plugin, zn's hooks for each agent (for OpenCode, the plugin file that zn wrote; other plugins stay), zn's hook launcher scripts in `~/.zn/hooks`, and MCP servers that `init --wrap-mcp` wrapped. It prints the list with the file paths. Besides the folder you are in, it lists the other projects where you ran `hooks install <agent> --project` (zn keeps a private list of them in `~/.zn/projects.json`) and removes zn's hooks from each one that still exists, touching only zn's own entries. A recorded project that is gone, or that zn cannot look at, is listed as `could not clean: <folder>` with the command to run yourself. A project that cannot be read or written (for example for lack of permission) stays in zn's list, and uninstall exits with code 1; only a folder that is really gone, or one that holds no zn hooks, is dropped from the list. Projects set up before zn kept that list are not known: see [Projects set up before zn recorded them](#projects-set-up-before-zn-recorded-them).
2. **It asks in your terminal.** Nothing is removed until you answer yes to "Remove what is listed above?". It asks this once, for the plugin, the hooks and the wrapped MCP servers together. If it only finds a vault, it skips this question and asks only the vault question (see 4).
3. **It removes what it listed.** For wrapped MCP servers it puts back the copy of the config saved before wrapping (changes you made to that file since are lost), then looks again and lists any server that is still wrapped, with the manual step. Hooks and the plugin are removed as the manual steps below do. For your user hooks of Claude Code, Codex CLI, Cursor, Antigravity, Gemini CLI and ZCode, it also deletes the launcher script `~/.zn/hooks/zn-hook-<agent>.sh`. The script is kept, and the output says so, if its hooks could not be removed or if the hooks file of your user or of the folder you are in still names it. The Claude Code script is shared by all your Claude Code profiles: it is also kept when the settings of another profile in your home folder (`~/.claude*`) name it, and whenever `CLAUDE_CONFIG_DIR` is set, because zn cannot see the other profiles then. The hooks that zn writes into a project call `zn` from your PATH, not this script. If a step cannot be done, it says so and prints what to run yourself: for example, a wrapped MCP server with no saved copy is left as it is (remove the "zn-gate shield" wrapper by hand), and if the `claude` command is not found, the plugin is not removed and the command to remove it is printed.
4. **It keeps your vault.** The vault holds your stored secrets. It is only deleted if you answer yes to a second, separate question, and the default is no. Before it asks, it lists everything that yes deletes: the vault files, the token maps of your projects, the vault audit log (`audit.jsonl`, the record of what the vault did), every `vault-backup-*` folder (the encrypted copies made by `zn vault reset`), the session key and the failed-unlock counter. It deletes them, then the vault key in your system keychain, and checks that none is left. If a file cannot be removed, the key is kept so what is left still opens, and uninstall says which files remain; if the keychain entry stays, it says so instead of reporting the vault as deleted. The rest of the `.zn` folder stays, including the decision log (`evidence.jsonl`, what zn-gate allowed or blocked) and your settings. The vault is kept, not deleted, if it is unlocked (run `zn-gate lock`, then run uninstall again) or if the computer is managed by a zn Team organization. Deleting it cannot be undone.
5. **It tells you if something is left.** If any step failed, it exits with code `1` (see [exit codes](cli.md#uninstall)); `0` means everything listed was removed.
6. **It runs `zn-gate check`**, so you see that zn-gate is off. If something did not finish, it says how many steps. Its very last line is the step for the program itself: `npm uninstall -g zn-gate`.

To see the list without changing anything, add `--dry-run`:

```bash
npx -y zn-gate uninstall --dry-run
```

Your `.env` files are never edited by `uninstall`. If you moved their values into the vault with `env shadow`, they hold markers such as `__ZN_API_KEY__`. Put the real values back before you delete the vault: see [Your `.env` files and the vault](#4-your-env-files-and-the-vault).

`uninstall` also does not run `npm uninstall -g zn-gate` or `pip uninstall zn-gate`. After the check, it only prints `npm uninstall -g zn-gate` as its last line, and that part is yours.

## What each command removes and leaves

This is a summary of the sections below. Each command is run in your own terminal.

| Command | Removes | Leaves |
| --- | --- | --- |
| `npx -y zn-gate uninstall` | What it lists and you confirm: the Claude Code plugin, zn's hooks for each agent (with their launcher scripts in `~/.zn/hooks`), and wrapped MCP servers (restored from the saved copy). | Your code and your `.env` files. The vault, unless you answer yes to the second question (that yes also deletes the vault audit log and the `vault-backup-*` folders). The rest of the `.zn` folder, including the decision log (`evidence.jsonl`) and your settings. The program itself (`npm uninstall -g zn-gate`). |
| `claude plugin uninstall zn-gate@usezn` | The Claude Code plugin. | Hooks, wrapped MCP servers, the vault and the program. |
| `npx -y zn-gate hooks uninstall claude-code` | zn's hooks for that agent (for Claude Code and ZCode, also zn's own `secrets` MCP server unless you add `--no-mcp`). A backup of the settings file is written first. | The plugin, wrapped MCP servers, the vault and the program. |
| `npx -y zn-gate init --revert` | The MCP wrapping: each MCP settings file is put back as it was saved before wrapping. | The plugin, hooks, the vault and the program. Later changes to those MCP files are lost. |
| `npm uninstall -g zn-gate` (last) | The program itself. | The `.zn` folder with the vault and settings. Zn's hooks, if you have not removed them first. |
| `pip uninstall zn-gate` (after that) | The Python package. | Everything else listed above. |

## What stays after uninstall

`zn-gate uninstall` removes the hooks, the plugin and the launcher scripts, and keeps the rest. These are what stays, and how to remove each one by hand. On Windows, `~` means your user folder, so `~/.zn` is `C:\Users\<you>\.zn`. On Windows, the hooks that zn writes for Codex CLI, Cursor, Gemini CLI and Antigravity are inline PowerShell commands, so there is no launcher script for them in `~/.zn/hooks`:

- **Compile cache** (`~/.zn/cache/compile/`). Compiled copies of zn-gate's code, which make the hooks start faster. Safe to delete: zn-gate rebuilds it on the next hook call. Remove it with `rm -rf ~/.zn/cache/compile` (in Windows PowerShell: `Remove-Item -Recurse -Force -LiteralPath (Join-Path $HOME '.zn\cache\compile')`; `rm -rf` does not work there).
- **Decision log** (`~/.zn/evidence.jsonl`). What zn-gate allowed or blocked. Kept on purpose. Remove it with `rm ~/.zn/evidence.jsonl` if you do not need that history (in Windows PowerShell: `Remove-Item -LiteralPath (Join-Path $HOME '.zn\evidence.jsonl')`); it cannot be recovered afterwards.
- **Empty launcher folder** (`~/.zn/hooks`). The launcher scripts are removed, but the folder stays. Remove it with `rmdir ~/.zn/hooks`, which works only when the folder is empty (in Windows PowerShell: `Remove-Item -LiteralPath (Join-Path $HOME '.zn\hooks')`; it asks before it removes a folder that still has files, so answer No).
- **Empty hooks files.** Codex CLI keeps `~/.codex/hooks.json` (or the file in the folder that `CODEX_HOME` names), which holds `{}` when it had nothing else in it. Cursor keeps `~/.cursor/hooks.json` with an empty `"hooks": {}` entry. Google Antigravity deletes its file when nothing else is in it. Empty hooks files do nothing; delete them by hand if you want them gone.
- **Settings backups** (`*.bak-zn-<time>`, for example `hooks.json.bak-zn-20261111T101010`). A copy of each settings file, written in the same folder before uninstall changed it. Do not copy one back unless you want the hooks back, because it still has them. Remove them by hand when you no longer need them.

To remove everything zn-gate keeps, do these steps in order.

1. Put your `.env` values back first (see [Your `.env` files and the vault](#4-your-env-files-and-the-vault)).
2. Run `zn-gate vault purge` (see [vault purge](cli.md#vault-purge)). It deletes the vault files and the vault key, and checks the result: it says so if a file or the key could not be removed. The key is in your system keychain, or, for a vault protected by a passphrase, in the file `identity.age` in the vault folder. If you answered yes to "Delete the vault too?" in `zn-gate uninstall` (the question starts with those words), this step is already done: that answer runs the same removal. Deleting the `.zn` folder alone does not remove a key kept in the system keychain; a key in `identity.age` is deleted with the folder.
3. Delete the `.zn` folder. It is in your home folder, or in the folder that `ZN_HOME` names if you set it. zn-gate turns a relative `ZN_HOME` into a full path from the folder you run it in, so check the full path before you delete anything. In Bash, print it with `case "$ZN_HOME" in /*) p="$ZN_HOME";; "") p="$HOME/.zn";; *) p="$PWD/$ZN_HOME";; esac; echo "$p"`. In PowerShell, use `if ($env:ZN_HOME) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:ZN_HOME) } else { Join-Path $HOME '.zn' }`. If the path is the folder you mean, delete it: in the same Bash session, `rm -rf -- "$p"`; in PowerShell, `Remove-Item -Recurse -Force -LiteralPath <the path you checked>`. That deletes the decision log, the statistics, your settings (`config.json`) and the `reach` and secret-request logs.
4. If you set `ZN_HOME`, also delete the compile cache in your account's own home folder, because it stays there and not in the `ZN_HOME` folder. If the folder exists, remove it with `rm -rf -- "$HOME/.zn/cache/compile"` in Bash or `Remove-Item -Recurse -Force -LiteralPath (Join-Path $HOME '.zn\cache\compile')` in PowerShell. Without `ZN_HOME`, step 3 already removed it.

If you deleted the folder first and the key is still in the keychain, remove it by hand. The name is `zn-vault` and the account is `age-identity` (use the name you set in `ZN_KEYCHAIN_SERVICE`, if any):

- macOS: `security delete-generic-password -s zn-vault -a age-identity`. If you set `ZN_KEYCHAIN_PATH`, add that keychain file at the end, for example `security delete-generic-password -s zn-vault -a age-identity <path-to-your-keychain>`; without it, the command searches only your default keychain.
- Windows: in Credential Manager, under Windows Credentials, delete the entry `zn-vault:age-identity`
- Linux: `secret-tool clear service zn-vault account age-identity`

The API key for `zn-gate connect` is a separate entry (service `zn-cloud`, account `cloud-api-key`). `zn-gate disconnect` tries to remove it from the keychain. If the keychain is locked or refuses the change, `zn-gate disconnect` still forgets zn's own setting, prints a message that the entry is left, and finishes without an error. To check, run the same command as above with the name `zn-cloud` and the account `cloud-api-key` (on macOS, `security find-generic-password -s zn-cloud -a cloud-api-key`; on Linux, `secret-tool lookup service zn-cloud account cloud-api-key`; on Windows, look for `zn-cloud:cloud-api-key` in Credential Manager). To delete a leftover entry, use the delete command for your system with those two values (on macOS, `security delete-generic-password -s zn-cloud -a cloud-api-key`, plus your `ZN_KEYCHAIN_PATH` file if you set it; on Linux, `secret-tool clear service zn-cloud account cloud-api-key`). The `zn-cloud` name does not change with `ZN_KEYCHAIN_SERVICE`.

## By agent

Find your agent in this table and run the command in your own terminal. Add `--project` only if you installed the hooks for one project, and run it from that project's folder. Each hooks command writes a backup of the settings file first.

**For any agent:** if you ran `init --wrap-mcp`, run `npx -y zn-gate init --revert` first, before the command in your row. Put the wrapped MCP servers back before you remove the hooks.

| Agent | Remove its hooks | Project install | Other step |
| - | - | - | - |
| Claude Code | `npx -y zn-gate hooks uninstall claude-code` | Yes, add `--project` | If you installed the plugin, remove it with `claude plugin uninstall zn-gate@usezn`. The hooks command also removes zn's `secrets` MCP server. |
| Codex CLI | `npx -y zn-gate hooks uninstall codex` | Yes, add `--project` | If you added the `secrets` MCP server to the Codex `config.toml` by hand, delete that entry. |
| OpenCode | `npx -y zn-gate hooks uninstall opencode` | Yes, add `--project` | If you added the `secrets` MCP server to `opencode.json` by hand, delete that entry. |
| Cursor | `npx -y zn-gate hooks uninstall cursor` | Yes, add `--project` | If you added the `secrets` MCP server to `~/.cursor/mcp.json` by hand, delete that entry. |
| GitHub Copilot (CLI experimental, VS Code not tested) | `npx -y zn-gate hooks uninstall copilot` | Yes, add `--project` | If you added the MCP server by hand, delete its entry in the settings file you edited. See [the VS Code page](editors/vscode.md#uninstall). |
| Google Antigravity | `npx -y zn-gate hooks uninstall antigravity` | Yes, add `--project` | None. |
| ZCode desktop app | `npx -y zn-gate hooks uninstall zcode` | No. ZCode runs no project hooks, so zn never installs them there: leave out `--project`. | The hooks command also removes zn's `secrets` MCP server. If you use the ZCode plugin, turn it off in Settings, then Plugins. The steps to remove the plugin are not published yet. |
| Gemini CLI (experimental) | `npx -y zn-gate hooks uninstall gemini` | Yes, add `--project` | None. |
| Windsurf (Devin Desktop) | None. zn installs no hooks for this agent, so `hooks uninstall` does not apply. | No | Delete the `zn-gate` entry from the MCP settings file you edited, and any `zn-gate shield` wrapper you added (put back its original command). Restart the agent. See [the Windsurf page](editors/windsurf.md#uninstall). |
| Cline | None. zn installs no hooks for this agent. | No | Delete the `zn-gate` entry from the MCP settings file you edited, and any `zn-gate shield` wrapper you added. Restart the agent. See [the Cline page](editors/cline.md#uninstall). |
| Zed | None. zn installs no hooks for this agent. | No | Delete the `zn-gate` entry from the MCP settings file you edited, and any `zn-gate shield` wrapper you added. Restart the agent. See [the Zed page](editors/zed.md#uninstall). |
| JetBrains AI Assistant | None. zn installs no hooks for this agent. | No | Delete the `zn-gate` entry from the MCP settings file you edited, and any `zn-gate shield` wrapper you added. Restart the agent. See [the JetBrains page](editors/jetbrains.md#uninstall). |
| Continue | None. zn installs no hooks for this agent. | No | Delete the `zn-gate` entry from the MCP settings file you edited, and any `zn-gate shield` wrapper you added. Restart the agent. See [the Continue page](editors/continue.md#uninstall). |

For Claude Code, Codex CLI, Cursor, Google Antigravity, Gemini CLI and ZCode, `hooks uninstall` leaves the launcher script `~/.zn/hooks/zn-hook-<agent>.sh` in place, if it exists, because other settings on the machine may use it. `npx -y zn-gate uninstall` removes it for your user hooks. Otherwise delete the file by hand. OpenCode and GitHub Copilot have no launcher script.

## Piece by piece

Use this if you want to remove only one part, or to do the steps yourself. Go in this order, with the wrapped MCP servers first, then the hooks, and the program last. Each command is run in your own terminal.

If you remove the parts by hand, use the order `zn-gate uninstall` uses: put back the wrapped MCP servers first (`init --revert`), because a saved copy put back after the hooks are removed could bring back zn's `secrets` server. Then the hooks, then the plugin, then your `.env` values and the vault if you want it gone, then the program (and the Python package).

### 1. MCP servers wrapped by `init --wrap-mcp`

```bash
npx -y zn-gate init --revert
```

This puts back each MCP settings file as it was saved just before zn wrapped it. Changes you made to those files later, such as MCP servers you added, are lost, so add them again afterwards. It only undoes MCP wrapping: it does not remove the plugin or any hooks. If you only ever ran `init` without `--wrap-mcp`, there is nothing for it to restore.

A zn-gate MCP server you added by hand (an entry named `zn-gate` in your agent's MCP settings) is not touched by any command here: delete that entry yourself.

### 2. Hooks (Codex CLI, Cursor, OpenCode, Antigravity, ZCode desktop app, GitHub Copilot, Gemini CLI, or Claude Code without the plugin)

```bash
npx -y zn-gate hooks uninstall claude-code
```

Use `codex`, `cursor`, `opencode`, `antigravity`, `zcode`, `copilot` or `gemini` instead of `claude-code` for the others (ZCode has no project hooks, so `--project` does not apply to it). Add `--project` if you installed the hooks for one project only; run it from that project's folder. A backup of the settings file is written first. For Claude Code and ZCode it also removes zn's own `secrets` MCP server. Add `--no-mcp` to leave MCP servers alone.

If you removed the program first (`npm uninstall -g zn-gate`), the hooks stay and your agent tells you that zn-gate is not installed any more; the command above still works. See [Troubleshooting](troubleshooting.md#18-your-agent-says-zn-gate-is-not-installed-any-more).

### 3. Claude Code plugin

```bash
claude plugin uninstall zn-gate@usezn
```

Or, inside Claude Code, type `/plugin`, open the **Installed** tab, pick zn-gate and choose **Uninstall**. To also remove the usezn plugin list, run `claude plugin marketplace remove usezn`.

### 4. Your `.env` files and the vault

If you ran `env shadow`, your `.env` file holds markers, and the real values are in the vault. If you remove zn-gate and delete the vault without putting the values back, those values are gone. Put them back first, with the name of the encrypted copy that `env shadow` printed when you ran it:

```bash
npx -y zn-gate env unshadow .env --backup <name>
```

zn-gate keeps the vault and its settings in a `.zn` folder in your home folder. Removing the plugin, the hooks or the program leaves it there; only `zn-gate uninstall` also deletes the launcher scripts in `~/.zn/hooks`. To delete the vault, answer yes to the second question of `zn-gate uninstall`: it deletes the vault files, the vault audit log (`audit.jsonl`), the `vault-backup-*` folders (encrypted copies of your secrets), the token maps, the session key and the vault key in your system keychain. The rest of the `.zn` folder stays: your settings and the decision log (`evidence.jsonl`), which you can delete by hand. It keeps the vault if it is unlocked (run `zn-gate lock`, then run uninstall again) or if the computer is managed by a zn Team organization. You can also delete the whole folder by hand once you have your values back. A vault cannot be recovered after that.

### 5. The program itself, last

Do this only after the hooks and the plugin are gone.

```bash
npm uninstall -g zn-gate
```

If you also installed the Python package, run `pip uninstall zn-gate` after that.

## Check that it is off

```bash
npx -y zn-gate check
```

`uninstall` runs this for you near the end, just before it prints the program removal as its last line. If it still reports something as set up, the line says which part is left and what to run.

## Common mistakes

- **Removing the program before the hooks.** `npm uninstall -g zn-gate` removes the program but not what it set up. The hooks stay in your agent's settings, and `zn-gate check` then reports lines such as `its hook cannot start: its zn-gate files (<path>) is no longer there`. See [The hooks are set up but cannot run](check.md#the-hooks-are-set-up-but-cannot-run). Run `npx -y zn-gate uninstall` first, and `npm uninstall -g zn-gate` last, as the uninstall output tells you.
- **Asking your agent to run uninstall.** It refuses when an AI agent runs it, and also when there is no interactive terminal (a script, or a pipe), and nothing changes: it prints `zn uninstall: Not allowed: zn-gate uninstall needs an interactive terminal. Open a terminal window yourself and run it there.` and exits with `77` (see [exit codes](exit-codes.md#set-up-and-check)). Open your own terminal and run it there. `--dry-run` is the one form that also works without a terminal, because it only prints the list.
- **Forgetting a `--project` install.** `uninstall` looks at your user settings and at the folder you run it in, not at every project on the computer. Hooks you installed with `--project` before zn recorded projects stay until you run `hooks uninstall <agent> --project` in that folder (uninstall cannot find them). Use `--dry-run` in a folder to see whether anything is listed. See [Before you remove it](#before-you-remove-it).
- **Expecting uninstall to delete the vault.** It keeps the vault unless you answer yes to the second question, and it keeps it anyway while the vault is unlocked or when a zn Team organization manages the computer. The rest of the `.zn` folder (settings and the decision log) is never deleted by it either. See [What each command removes and leaves](#what-each-command-removes-and-leaves).
- **Deleting the vault before putting your `.env` values back.** If you ran `env shadow`, your `.env` file holds markers, `uninstall` does not edit it, and the real values are only in the vault. Run `env unshadow` first. See [Your `.env` files and the vault](#4-your-env-files-and-the-vault).

For the questions people ask most, see [Uninstall](faq.md#uninstall) in the FAQ.

## Related

- [Files zn-gate writes in each editor, and how to remove them by hand](editors/remove-by-hand.md)
- [Every command and exit code](cli.md#uninstall)
- [Keep your `.env` values in the vault](secrets.md)
- [Words you do not know](glossary.md)
