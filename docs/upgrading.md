# Upgrading zn-gate

What to do when you update zn-gate: which steps are always needed, which only
some releases ask for, and how to confirm that your agents are still protected.

Run every command below in your own terminal, not through an AI agent: zn's
hooks refuse `zn hooks install` and a few other commands when an agent starts
them.

## The short version

1. Update the package: `npm install -g zn-gate` (and `pip install -U zn-gate` if
   you use the Python package). If you only ever run `npx -y zn-gate ...`, there
   is nothing to update.
2. Look up your old and new versions in [the table below](#what-each-release-asks-you-to-do).
   Most releases need nothing more.
3. Run `zn-gate check`. Every agent that is set up should say **OK**.

The hook launchers of `zn hooks install` keep the SHA-256 of zn-gate's hook
runner, and of every other zn-gate file the hook loads (the code and data under
`lib/`, `package.json` and `bin/cli.js`), and run a file only while it matches.
A file that changed, that the launcher does not list, or that lies outside the
package stops the hook with the same block as a changed runner. `npm update -g
zn-gate` rewrites the launchers by itself (an install step of the package). If
your update does not run install scripts, the launchers are not refreshed, and
what happens depends on how you installed zn-gate:

- **pnpm** (`pnpm add -g zn-gate@<newer>`) skips install scripts. The old
  version's folder stays on disk, so the hooks keep working but run the runner
  of the previous version, with its older rules, until you run
  `zn hooks install <agent>` again. `zn-gate check` still says **OK** and adds a
  note that names the older version.
- **bun** and `npm install --ignore-scripts` skip them too. The zn-gate files
  changed, so the hooks block tool calls and say so until you run
  `zn hooks install <agent>` again for each agent.

If you installed or updated with `sudo`, run `zn hooks install <agent>` again as yourself (without `sudo`) after the update.

If `zn-gate check` says an agent is not protected, it also prints the command
that fixes it.

### Upgrade methods

| Method | Command | Then |
|---|---|---|
| npm (global install) | `npm install -g zn-gate` | Run `zn-gate check`. |
| pip (Python package) | `pip install -U zn-gate` | Run `zn-gate check`. |
| npx | `npx -y zn-gate ...` | Nothing to update. |
| Claude Code plugin | `/plugin` inside Claude Code, or `claude plugin update zn-gate@usezn` in your terminal | Start a new Claude Code session. |

## Run `zn hooks install <agent>` again when a release changes the hook

The hooks of `zn hooks install` (Claude Code, Codex CLI, Cursor, ZCode desktop app) are written into
the agent's own settings, so a new zn-gate does not rewrite them by itself. When
a release adds or changes a hook, the release notes in the
[changelog](../CHANGELOG.md) say so and name the agent. Run the install again
for that agent:

```bash
zn hooks install claude-code   # or codex, cursor, opencode
```

Running it again is safe: it updates zn's own entries and leaves the rest of
your settings alone. From 1.13.0, `zn-gate check` also tells you when the Claude Code hooks it
finds lack a hook that your zn-gate has.

Other cases:

- **The zn-gate plugin for Claude Code** is added from the usezn marketplace at
  a plugin tag (`plugin-v` and the zn-gate version it pins). That tag never
  moves, and the plugin has no auto-update (Claude Code leaves it off for
  third-party marketplaces), so it stays on that release until you move it. To
  move to the newest plugin release, run this in your own terminal; the steps
  work however the marketplace was added before:

  ```bash
  claude plugin marketplace remove usezn
  claude plugin marketplace add usezn/zn#plugin-v1.17.0
  claude plugin install zn-gate@usezn
  ```

  Start a new Claude Code session afterwards. `zn-gate check` tells you when the
  plugin is older than your zn-gate. The plugin installs the zn-gate release it
  is pinned to, so you do not run `zn hooks install` for it. Do not keep both the plugin and the hooks of
  `zn hooks install claude-code`: both would run. Remove the hooks with
  `zn hooks uninstall claude-code`.
- **OpenCode** uses a small plugin file that zn-gate writes. Run
  `zn hooks install opencode` again when a release says so.
- **Project installs** (`zn hooks install <agent> --project`) write files you can
  commit (`.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`,
  `.opencode/plugins/zn-gate.js`). They call `zn` from your PATH, so they follow
  the zn-gate you have installed. Run the install again in the project when a
  release changes the hook, and commit the changed file.

## Codex asks you to trust the hooks again

Codex runs a hook only after you trust it, and it asks again when a hook is new
or has changed. After `zn hooks install codex` (the first time and after any
release that changes the hook), open Codex and approve the hooks in `/hooks`.
Until you do, Codex does not run the new or changed hook, so zn is not checking
that part. `zn-gate check` shows Codex as protected only when the hook works.

For automation that already verifies its own hooks, `codex exec
--dangerously-bypass-hook-trust` skips the question for one run. Do not use it
for everyday work.

## Node.js was upgraded, moved or removed (nvm, fnm, Homebrew)

A user install of the hooks writes the paths of the Node.js and of the zn-gate
files it was run from. A global npm package belongs to one Node.js version, so
`nvm use`, `nvm uninstall`, a Homebrew Node.js upgrade or a new Node.js install
can leave the hook pointing at something that is gone.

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
  failure and carries on: tool calls and prompts go ahead unchecked.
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
  fails open, so that output is not scrubbed. Copilot has no launcher, and it
  lets a call through when a hook times out, so zn sets a 15-second timeout on
  its hooks and blocks the call itself at 11 seconds.
- **OpenCode**: the plugin starts the hook itself. When the hook cannot start,
  times out or gives no valid answer, the tool call is blocked, the message is
  not sent and the tool output is withheld, for user and project installs alike.
- **Antigravity**: Antigravity does not document what a hook that cannot start
  does. With a user install, the launcher answers a deny with the repair step
  (the one block Antigravity documents), so the tool call is blocked. A
  project install wraps `zn hook antigravity` in a one-line guard (`sh -c`, PowerShell on
  Windows), so a missing `zn` or `node` ends in that deny too. Only hooks installed
  by an older zn-gate keep the plain command: for those, zn-gate cannot promise
  anything (the call may be blocked with no message from zn, or run). Not tested:
  a hook that times out.
- **ZCode**: ZCode's documentation says exit code 2 or a deny answer blocks and any
  other non-zero exit code fails the hook recoverably; it does not say what happens
  when a hook cannot start or times out (not tested). With the user install (the only one
  ZCode has), the launcher exits 2 with the repair step on tool calls, permission
  requests and prompts, and after a tool has run zn only warns. The launcher also
  stops a hook that has not finished after 2 minutes and blocks the call, on Windows
  too; zn sets a 5-minute timeout on its hook entries. If a hook takes longer than
  5 minutes (a very busy computer), ZCode runs the call. If ZCode cannot
  start the launcher itself (the file deleted or not executable), the call goes
  ahead unchecked.

`zn-gate check` says which agents are in this state.

To fix it, with the Node.js you want to keep:

1. Run `npx -y zn-gate check`. It names each agent that is not protected and the
   command that fixes it.
2. Usually that is `npm install -g zn-gate`, then `zn hooks install <agent>`. If
   you use Codex, trust the changed hooks in `/hooks` (see above).
3. With the zn-gate plugin for Claude Code, fix Node.js (the plugin needs 20.19
   or later) and start a new Claude Code session.
4. If you need your agent right away, turn zn off for it until it is fixed:
   `npx -y zn-gate hooks uninstall <agent>` (the `zn` command may be gone with the
   old Node.js), or `claude plugin disable zn-gate@usezn` for the plugin. Turn it
   back on with `zn hooks install <agent>` or
   `claude plugin enable zn-gate@usezn`, then run `zn-gate check` again.

The same text is in [compat.md](compat.md#if-your-agent-blocks-every-prompt).

## Check that it works

```bash
zn-gate check
```

It sets up a temporary folder with a `.env` file that holds a fake key and an
ordinary file, asks each agent's installed hook to read both, and counts an agent
as protected only when the `.env` file is blocked and the ordinary file is
allowed. Nothing is sent and no setting changes. [What the output means](check.md).

## What changes when you update to 1.14

A checklist of what the changes collected for 1.14 ask of you. Skip a line that
does not apply to you. The [changelog](../CHANGELOG.md) has the full list.

After updating, run these in your own terminal:

- [ ] **Run `zn hooks install <agent>` again** for each agent you installed hooks
  for with `zn hooks install`: `claude-code`, `codex`, `cursor`, `gemini` and
  `antigravity`. This switches an existing install to the changes in this
  release: the hook launcher script that blocks instead of running a call
  unchecked when Node.js is gone, the check of MCP tool calls in Claude Code and
  Codex, and the Codex hooks for `PermissionRequest` and `Stop`. With the Claude
  Code plugin, remove the marketplace and add it again at the newest plugin
  tag (the steps are under "Other cases" above), then start a new session.
- [ ] **Codex: trust the changed hooks.** Open Codex and review them in `/hooks`
  (see [above](#codex-asks-you-to-trust-the-hooks-again)).
- [ ] **Claude Code plugin: check your Node.js.** The plugin now needs Node.js
  20.19 or later, not 20.12. On an older Node.js, `zn-gate init` sets up zn's
  hooks instead, and `zn-gate check` explains why. zn-gate itself and zn's hooks
  still run on Node.js 18 and later.
- [ ] **Run `zn-gate check`.** Every agent that is set up should say **OK**. It
  now also reports a Codex setup that has another tool's `PreToolUse` or
  `PermissionRequest` hook, and a hook whose script is missing.

Changes in behavior that you may notice:

- [ ] **New questions and blocks in the agent hooks.** They ask before an agent
  writes to files such as `AGENTS.md`, `CLAUDE.md` or `.cursorrules`
  (`hooks.agentInstructionWrites`), ask before a network request that carries
  personal data or a literal secret ([egress check](egress-check.md),
  `hooks.egressCheck`), and refuse a recursive delete of the home folder, the
  filesystem root or a system folder, and a write to a disk device
  (`hooks.blockDestructiveCommands`). Each can be changed in `~/.zn/config.json`.
- [ ] **Agents can no longer run `zn-gate uninstall`.** Run it yourself in your
  own terminal.
- [ ] **A tool result larger than 4 MB is blocked** by the SDK functions and the
  Python framework integrations. The agent hooks are unchanged. The block message
  names the opt-out (`ZN_ALLOW_TRUNCATED=1`).
- [ ] **`DEBUG=*` no longer turns on zn's technical detail.** Use `ZN_VERBOSE=1`
  or `DEBUG=zn`.
- [ ] **Project installs for Claude Code** (`--project`) now write `zn hook
  claude-code` in the shared files instead of machine paths. Run the install
  again in the project and commit the changed file.

If you use the Python package (`pip install -U zn-gate`):

- [ ] **LangChain:** `ZnGuardCallbackHandler(on_block="return")` now raises
  `ValueError`; use `guard_langchain_tool(tool, on_block="return")`. The package
  now needs `langchain-core` 1.3.3 or later.
- [ ] **`guarded_tool`** now checks a tool's output for prompt injection by
  default. Pass `check_result=False` to keep the old behavior.
- [ ] **`check_tool_call` and `@guard`** now read the strings inside objects, and
  block a generator or other one-shot iterator (pass a list). Check that your
  tools still pass.

## Going back to the previous version

Run these in your own terminal, not through an AI agent. Going back does not
touch your code or your vault.

If you keep the hooks and only change the program, run the hook install again
right after the change. Until you run `zn hooks install <agent>` for each agent
with the older version, that agent's hooks block its actions: zn fails closed on
purpose, so nothing runs unchecked. Run step 4 below straight after the install
of the older release.

1. Remove the hooks of each agent you set up with `zn hooks install`:
   `npx -y zn-gate hooks uninstall claude-code` (use `codex`, `cursor`,
   `opencode` or `antigravity` for the others, and add `--project` for a project
   install). With the Claude Code plugin, see [Remove zn-gate](uninstall.md#3-claude-code-plugin).
2. Remove the program: `npm uninstall -g zn-gate`, and `pip uninstall zn-gate`
   if you also installed the Python package
   ([details](uninstall.md#5-the-program-itself-last)).
3. Install the older release with your package manager, the same way you
   installed zn-gate the first time. The commands on this page
   (`npm install -g zn-gate`, `pip install -U zn-gate`) install the newest release.
4. Run `zn hooks install <agent>` again for each agent, and trust the hooks in
   `/hooks` if you use Codex.
5. Run `zn-gate check`. Every agent that is set up should say **OK**.

Before you go back, look up your versions in
[the table below](#what-each-release-asks-you-to-do): one row says not to go back
to 1.7.1 in a zn Team organization with Warn rules. For the full removal steps,
see [Remove zn-gate](uninstall.md).

## Changes that now stop or refuse something

Some changes after 1.18.0 make zn stop or refuse something that an existing setup used to get away with. Nothing here needs action if your setup is healthy. If one of these shows up after you update, find it below: each entry says what you see and the one step to get back to work.

### `zn start` stops a tool call when the audit record cannot be written

**What you see:** a tool call is stopped instead of passed on when zn cannot write its audit record, for example because the disk is full or the audit database became read-only after zn started. Before, zn passed the call on and only logged the failure.

**What to do:** fix the cause: free disk space, or make the audit database file and its folder writable (see [Troubleshooting](troubleshooting.md#messages-when-the-gateway-starts-zn-start)). Only if you accept calls that run without an audit record, set `audit.require_write` to `false` in `zn.json`, or set `ZN_AUDIT_REQUIRE_WRITE=0`, to get the earlier behavior back.

### `ZN_LOCAL_ONLY` now covers every call to zn cloud

**What you see:** while `ZN_LOCAL_ONLY` is set, `zn-gate team join`, `sync`, `leave`, `status-report` and `connect` refuse to run and exit with a non-zero code, `disconnect` runs only with `--no-revoke`, and the shared usage counts are not uploaded. Before, the switch stopped only text analysis. `zn-gate scan --package`, which reads the public npm registry, is the one command it does not block.

**What to do:** unset `ZN_LOCAL_ONLY` for the command that needs zn cloud. A vault that is already unlocked keeps the setting it started with, so run `zn lock` and `zn unlock` again with the switch set the way you want it.

### `zn analyze` and `zn mcp` refuse to start when a signing key is set and no policy loads

**What you see:** with a signing key or a list of allowed policy hashes set, `zn analyze` and `zn mcp` now stop at start-up when no policy can be loaded, as `zn start` already did. Before, they started without any policy.

**What to do:** check that the policy files are in the policy folder and that their signatures match the key or the hashes. If you do not use signed policies, unset the signing key and the allowed hashes.

### `zn analyze` answers "block" when the neural check cannot run

**What you see:** when the neural or fusion check that your settings turn on cannot run (the model failed to load, `ZN_FAST_BOOT` is set, or the check failed), `zn analyze` prints a result with a `degraded` field and a block with the rule `check_unavailable`, writes a message to stderr and exits with code 2. The `analyze_prompt` tool of `zn mcp` returns an error result. Before, the result was a plain allow and the missing check left no trace.

**What to do:** fix what keeps the check from running (the model file, memory, or remove `ZN_FAST_BOOT`, which is for tests only). To run without the neural check on purpose, turn it off in your settings.

### `zn analyze` blocks text over 4 MiB

**What you see:** `zn analyze` checks text up to 4 MiB in full (the limit was 64 KiB). A longer text gets the block verdict `size:oversize` and exit code 2. The `analyze_prompt` tool answers it with an error result.

**What to do:** send the text in smaller pieces.

### An unknown `kms.kms_type` stops `zn start`

**What you see:** only `local` and `aws` are accepted for `kms.kms_type` (capitals and spaces around the value are ignored). Anything else, such as `AWS-KMS` or `aws_kms`, and an empty value, stops zn at start-up with a message that suggests the closest valid value. `kms.kms_type = "aws"` without `kms.key_id` stops it too. Before, zn quietly used the local vault or the key from your settings.

**What to do:** set `kms.kms_type` to `local` or `aws`, and give `kms.key_id` when you use `aws`.

### The Node.js cloud client refuses a URL that is not `https://`

**What you see:** a `ZN_API_URL` or `--url` that does not start with `https://` is refused before anything is sent, so an API key cannot travel in clear text. `http://` is accepted only for `localhost`, `127.0.0.1` and `::1`. The call then falls back to the local rules like any other cloud error.

**What to do:** use an `https://` address.

### `zn hooks install --project` refuses links outside the project

**What you see:** `zn hooks install --project` and `zn hooks uninstall --project` stop with exit code 64 when an agent's project settings file is a symbolic link or has other hard links, when a folder on its path is a link, or when the path leaves the project. Nothing is read, backed up or written. Before, zn followed the link.

**What to do:** replace the link with a regular file inside the project, or move the real file into the project, and run the command again.

### `evidence` refuses to overwrite or follow some paths, and the verify wording changed

**What you see:**

- `evidence --export --output FILE` refuses a symbolic link (or Windows junction) at that path with exit code 2. A regular file there is still replaced.
- `evidence --export --manifest` refuses, with exit code 2, when `FILE.manifest.json` already exists or is a link, and writes nothing.
- `evidence pack --out` refuses a link or a folder that cannot be read with exit code 2.
- `evidence --verify` no longer prints "ALL SHA-256 HASHES VERIFIED (IMMUTABLE)". It prints "CHAIN INTACT" with the number of records and the tip hash. A script that looks for the old text will stop matching.

**What to do:** give a path that is not a link, or move or delete the old manifest first. In a script, test the exit code, not the text. Keep the tip hash and the record count somewhere else and compare them later: the chain proves that no record was changed in the middle, not that the log was not cut short.

### A broken custom rules file is no longer treated as "clean"

**What you see:** when the project rules file (`zn.config.json` or `.znrules`) cannot be read or holds an invalid pattern, zn no longer treats tool output as clean. The agent is told that the custom patterns were not checked, and zn prints one line on stderr. Commands were already blocked in that case.

**What to do:** fix the file.

### Some commands and calls that passed before are now blocked

**What you see:** the checks are stricter in several places, so an action your agent ran before can now be blocked with a plain message that names the reason:

- a shell command nested more than three levels deep, or a command whose variables could not be filled in within the size limit;
- a recursive delete run through an interpreter with a versioned name (`python3.11.2`, `node22`), and the `.env` file and zn state folder in more spellings (glued names, Windows and Git Bash paths, paths read after `cd`);
- an MCP tool call whose arguments name the zn state folder, a credential file or a private key;
- a web fetch whose URL has a part over 1 MB, because zn cannot check it all.

**What to do:** read the message: it says what zn could not check. Ask your agent to do it in a simpler way (a flatter command, a plain path, a shorter URL). If the action is yours to take, run it in your own terminal. See [Troubleshooting](troubleshooting.md#block-and-warn-reasons-by-family).

## What each release asks you to do

Versions from 1.8.0 on. "No action" means that updating the package is enough.
For the full list of changes, see the [changelog](../CHANGELOG.md).

| Version | Date | What to do |
|---|---|---|
| 1.14.0 | 2026-10-27 | A CI job or pre-commit hook that runs `zn-gate scan` can now exit `3` when a file was skipped (for example a JSON or Markdown file of 2 MiB or more) or when no file was read. Pass `--allow-partial` to accept skipped files (an empty scan still exits `3`); in the GitHub Action set `allow-partial: true`, and in pre-commit add `args: [--allow-partial]` to the `zn-gate-scan` hook. |
| 1.14.0 | 2026-10-27 | **A secret marker in a command's arguments is now refused**, because arguments are visible to other processes and to command-line logs. Before: `psql "postgres://user:__ZN_DB_PASSWORD__@db/app"`. After: `zn secret set PGPASSWORD --command psql`, then `zn run --secrets PGPASSWORD -- psql "postgres://user@db/app"`, where psql reads the variable itself. A secret kept for a program or a file (`env` or `file` mode) is no longer sent by `secrets_http_request`: run `zn secret allow NAME --mode proxy` if an API needs it. Approvals saved by earlier versions do not carry over: the first time a command uses a secret after you update, zn asks you to approve it again. A vault that is already unlocked while you update is restarted by `zn unlock`. |
| 1.13.0 | 2026-10-19 | If you installed Claude Code hooks with `zn hooks install claude-code`, run it again to add the hook that checks what a typed skill or command expands into (`zn-gate check` tells you; the plugin has it already). On a Node.js older than 20.12, `zn-gate init` sets up hooks instead of the plugin; if you have the plugin there, `check` gives the way out. In a GitHub workflow that uses the Action without `version`, set `version` to choose what runs: the 1.12.0 Action defaulted to 1.10.0. |
| 1.12.0 | 2026-10-18 | No action. If you verify release signatures, the signer workflow is now `build-release.yml` (see [verify-release.md](verify-release.md)). |
| 1.11.0 | 2026-10-17 | No action. A CI job that fails when `zn-gate scan` finds secrets can start failing on tokens of the new types (for example Square, Discord, Grafana or Notion tokens): look at each finding and rotate any real token. |
| 1.10.0 | 2026-10-16 | If a script runs `zn unlock` with the system keychain, it now needs an interactive terminal (`--passphrase-stdin` with the passphrase backend still works from a pipe). |
| 1.9.1 | 2026-10-16 | No action. A CI job that fails on `zn-gate scan` findings can start failing on more secret types. With Node.js older than 18, the `zn-gate` and `zn` commands stop with a message that says how to install Node.js 18 or later. |
| 1.9.0 | 2026-10-16 | If a script runs `zn-gate init` without options to wrap MCP servers, change it to `zn-gate init --wrap-mcp`: plain `init` is now a guided setup that runs only in your own terminal. |
| 1.8.2 | 2026-10-15 | No action. |
| 1.8.1 | 2026-10-15 | Update if you use the agent hooks; no other step. |
| 1.8.0 | 2026-10-15 | Run `zn unlock` once after updating: a vault still running from an older version keeps secrets as markers and tokens in the hooks until it restarts. Python 3.8 and 3.9 are no longer supported (pip there keeps installing 1.7.1). In a zn Team organization with Warn rules, do not go back to 1.7.1. |

If you are updating from a version older than 1.8.0, go through the rows of every
release in between. Older releases are in the [changelog](../CHANGELOG.md).

## Next steps

- [Example: upgrade checklist](examples/upgrade-checklist.md) is a one-screen version of this page, with the steps to run before, during and after the update.
- [Verifying a zn-gate release](verify-release.md) shows how to check the checksums, the signatures and the provenance of the zn-gate release you installed.
- [Remove zn-gate](uninstall.md) explains how to remove zn-gate in one step, or piece by piece, if an update does not work out.
