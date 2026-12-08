# Exit codes

One page with the exit code of every `zn-gate` command, and of the GitHub Action. It repeats what [Command line reference](cli.md) and [GitHub Action](github-action.md) say; read those pages for the full detail of each command.

A command that succeeds exits with `0`. A command that is not listed here with a code does not use it.

## Quick reference

One row per exit code. The source column names the function in the code that returns the code, so you can check each row there (line numbers move with every release). The per-command tables below list the codes each command uses.

| Code | Meaning | Commands that return it | Usual fix | Source |
|---|---|---|---|---|
| `0` | Done, or nothing to report. | `scan` with no findings; `check` and `doctor` when every agent that is set up is protected; `check --hooks` when every hook is OK; `hook` when the action is allowed, or blocked through the agent's deny answer (see [Hooks](#hooks-read-the-answer-not-only-the-exit-code)); `analyze` when the text is allowed. | Nothing to fix. | `coverageExit` in `bin/cli.js`, `exitCodeOf` in `lib/check.js`, `report` in `lib/hooks-list.js` |
| `1` | The command ran and found a problem, or it failed. | `scan` with findings, or with a path that does not exist; `check` and `doctor` when an agent is not protected or the project rules have errors; `check --hooks` when a hook is stale or broken; `evidence --verify` when the log chain is broken; npm `evidence --export` when the log cannot be read to the end or its chain does not verify; `analyze` with no text; `hook` when the agent name is unknown; `uninstall` when you answer no or a step fails. | Read the message. Run `zn-gate check` in your own terminal to see which agent or rule needs a fix. | `handleScan` and `coverageExit` in `bin/cli.js`, `exitCodeOf` in `lib/check.js`, `report` in `lib/hooks-list.js`, `main` in `bin/cli.js` (`evidence`, `analyze`), `run` in `lib/uninstall.js`, `main` in `lib/hooks/runner.js` |
| `2` | The command was used wrongly, or the action was blocked. | `scan` with an unknown `--format`; `reach` with a wrong option or a path that is not a folder; `analyze` when the text is blocked; `hook` when the event cannot be read (empty input or not JSON); `evidence --export --output` when the output is the evidence log itself. | For a usage error, check the options in the [command line reference](cli.md) and run the command again. For a block, read the message and follow its next step in your own terminal. Do not look for a way around the block. | `handleScan` and `runReachCommand` in `bin/cli.js`, `main` in `bin/cli.js` (`analyze`), `main` in `lib/hooks/runner.js` |
| `3` | A scan read no file, or skipped a file or folder it should have read. | `scan` | Fix the access problem, or check the path. Use `--allow-partial` only when you accept the skipped items. | `coverageExit` in `bin/cli.js` |
| `64` | Wrong usage for the run and secrets commands. | `run`, `secret`, `env`, `hooks`, `vault log` (see [secrets and the vault](#secrets-and-the-vault)). | Check the command name and options in the [command line reference](cli.md), then run it again. | `runBroker` in `lib/broker/run.js`, `dispatch` in `lib/broker/cli.js` |
| `77` | zn refused on purpose: a value was not shown, or the action was not allowed or not approved. | `run`, `secret`, `env`, `hooks`, `vault log` (see [secrets and the vault](#secrets-and-the-vault)). | If the action is needed, the user runs it in their own terminal. | `runBroker` in `lib/broker/run.js`, `dispatch` in `lib/broker/cli.js` |
| `127` | The program that `run` was asked to start was not found. | `run` | Check the program name and that it is on your PATH, then run the command again. | `runBroker` in `lib/broker/run.js` |

zn-gate does not return `126`. A command that zn-gate starts ends with its own code when it stops, for example 143 or 137 after a time limit (see the `ZN_RC` handling in `lib/agents/launcher.js`).

## Which exit code in a script

In a script, these three codes are the ones you will check most. The [full table](#common-codes) and the per-command tables below list the rest.

| Code | What to do in the script |
|---|---|
| `0` | Carry on: the command is done, or it found nothing to report. |
| `1` | Stop and look: the command ran and found a problem. |
| `2` | Fix the call: the command was used wrongly, or `analyze` blocked the text. |

## Hooks: read the answer, not only the exit code

`zn-gate hook <agent>` is the command your agent runs before a tool call or a prompt. It reads the event on standard input and prints the agent's answer on standard output. When it blocks an action, most agents read the block from that answer, not from the exit code: the hook prints the agent's deny answer with zn's reason and exits with `0`. Exit code `2` is used only when the event cannot be read (empty input, or input that is not JSON). Exit code `1` means the agent name is unknown.

Measured with each agent's own event shape, in a fake home folder, with a blocked read of a fake `.aws/credentials` file (Codex: a blocked shell command), an allowed read, and input that is not JSON:

| Agent | Blocked action: standard output | Blocked action: exit code | Event that cannot be read: exit code and standard output |
|---|---|---|---|
| Claude Code | deny answer (`hookSpecificOutput`) | `0` | `2`, nothing on standard output |
| Codex CLI | deny answer (`hookSpecificOutput`) | `0` | `2`, nothing on standard output |
| Cursor | deny answer (`permission`) | `0` | `2`, deny answer |
| OpenCode | `{"action":"deny"}`, which the plugin turns into a throw | `0` | `2`, nothing on standard output (the plugin blocks a runner that fails) |
| Antigravity | deny answer (`decision`) | `0` | `2`, deny answer |
| GitHub Copilot CLI | deny answer (`permissionDecision`) | `0` | `2`, deny answer |
| Gemini CLI | deny answer (`decision`) | `0` | `2`, deny answer |
| ZCode | deny answer (`hookSpecificOutput`) | `0` | `2`, nothing on standard output |

The same holds for every other check the hook makes, including the newer refusals of long encoded commands and of recursive deletes run through a versioned interpreter: they are deny answers with exit `0`. The optional signed-instruction-file check (`hooks.instructionSignatures` in `~/.zn/config.json`) never blocks and never changes the exit code: a file that is not signed, or whose signature does not verify, produces a warning (Codex CLI at session start, Claude Code in the decision log) and the hook still exits `0`. See [the threat model](threat-model.md#failure-behaviour).

An allowed action exits with `0` for every agent. An Antigravity event that carries no tool call is answered with a deny and exits with `0`, so for that case too the answer is what blocks the call.

If you read the hook's output in a script or a CI job, check the answer on standard output (for example the `permissionDecision`, `decision`, `permission` or `action` field, as the table shows) and not only the exit code. A `0` can still be a block.

## For CI authors

In a pipeline, branch on the exit code and not on the text a command prints. The codes are listed on this page; the wording of a message is not a promise. For the Action itself, see [GitHub Action](github-action.md). For `hook`, read the answer as well (see [Hooks](#hooks-read-the-answer-not-only-the-exit-code)).

| What you want to know | Exit code | Where |
|---|---|---|
| The text was blocked | `2` | `analyze` |
| An agent's action was blocked by its hook | `0` with a deny answer on standard output; `2` only when the event cannot be read | `hook`: read the answer, not only the exit code |
| zn refused on purpose, or the action was not allowed or not approved | `77` | `run`, `secret`, `env`, `hooks`, `vault log` (`secret get` always exits `77`) |
| The command was used wrongly | `2`, or `64` for `run`, `secret`, `env`, `hooks` and `vault log` | most commands |
| The command needs a person at a terminal | `77` for `uninstall`, `hooks install` and `hooks uninstall`, `2` for `pins` | a pipeline has no interactive terminal, so do not run these there |
| A scan was not complete | `3` | `scan` |
| The program that `run` should start was not found | `127` | `run` |
| `run` was stopped by a signal | `130` after `SIGINT`, `143` after any other signal | `run` |

When the program that `zn run` started ends normally, `zn run` exits with that program's own code, so a `1`, `2`, `64` or `77` from `run` can come from your program and not from zn-gate. When the program ends because of a signal, `zn run` has no code to pass on and returns `130` or `143` as in the table.

## Common codes

| Code | Meaning |
|---|---|
| `0` | Done, or nothing to report. |
| `1` | The command ran and found a problem (findings, a failed check, an error), or the command name is unknown. |
| `2` | The command was used wrongly, or `analyze` blocked the text. |
| `64` | Wrong usage, for the secrets commands (`secret`, `env`, `hooks`, `vault log`, `run`). |
| `77` | zn refused on purpose, for example to print a secret value. |
| `127` | `run` could not find the program you asked it to start. |

## Set up and check

| Command | Codes | Meaning |
|---|---|---|
| `init` | `0`, `1`, `2` | `0` done or already protected; `1` no supported agent found, or the steps were only printed, or (with `--wrap-mcp`) a config could not be changed, or (with `--revert`) a config could not be restored, for example because the disk is full; `2` an unknown argument. |
| `uninstall` | `0`, `1`, `64`, `77` | `0` removed or nothing to remove; `1` you answered no or a step failed; `64` an unknown option; `77` no interactive terminal or an agent ran it, so nothing changed. |
| `check` (`doctor`) | `0`, `1`, `2` | `0` every agent that is set up is protected; `1` an agent is not protected, or none is set up; `2` an unknown option. |
| `status` | `0`, `2` | `0` done; `2` an unknown option. |
| `test` | `0`, `1`, `2` | `0` all built-in examples passed; `1` at least one failed; `2` an unknown option. |
| `version` | `0` | Always `0`. |
| `connect` | `0`, `1`, `2` | `0` connected or already connected; `1` nothing was saved, or `ZN_LOCAL_ONLY` is set (the command refuses to run); `2` the command was used wrongly. |
| `disconnect` | `0`, `1`, `2` | `0` the local setting was removed or there was nothing to remove; `1` something was not done, or `ZN_LOCAL_ONLY` is set and you did not pass `--no-revoke` (without `--no-revoke` the command could revoke the key online, so it refuses); `2` the command was used wrongly. |

## Scan and review

| Command | Codes | Meaning |
|---|---|---|
| `scan` | `0`, `1`, `2`, `3` | `0` nothing found and everything that matched was read; `1` something was found or the path does not exist; `2` an unknown `--format`; `3` the coverage is incomplete: no file was read, or a file or folder that should have been read was not. |
| `audit` | `0`, `1`, `2` | `0` nothing at or above `--fail-on`; `1` findings at or above it; `2` wrong usage or a path that is not a folder. |
| `reach` | `0`, `1`, `2` | `0` done; `1` findings meet `--fail-on`; `2` wrong usage or a failure. |
| `analyze` | `0`, `1`, `2` | `0` the text is allowed; `1` no text given; `2` the text is blocked. |
| `pins` | `0`, `2` | `0` done; `2` wrong usage, no terminal, an agent running it, or the approval was not confirmed. |

## Secrets and the vault

| Command | Codes | Meaning |
|---|---|---|
| `secret`, `env`, `hooks`, `vault log` | `0`, `1`, `64`, `77` | `0` done; `1` another error; `64` wrong usage; `77` refused on purpose (`secret get` always exits `77`). |
| `run` | the code of your command, `1`, `64`, `77`, `127` | Your command's own code; `1` another error; `64` wrong usage; `77` not allowed or not approved; `127` the program was not found. |
| `unlock` | `0`, `1`, `2` | `0` unlocked; `1` an error, for example the vault could not be opened; `2` the command was used wrongly. |
| `lock` | `0`, `2` | `0` done, also when the vault was not unlocked; `2` the command was used wrongly. |
| `vault` and `vault status` | `0`, `2` | `0` done; `2` wrong usage. |
| `vault log export` | `0`, `1`, `2` | `0` done; `1` error; `2` without `--otlp`. |
| `vault verify` | `0`, `1`, `2` | `0` the vault audit log is correct; `1` it is broken, or the vault is locked so the log cannot be checked; `2` wrong usage. |
| `vault forget` | `0`, `1`, `2` | `0` done, or there was no token map for the folder; `1` when the vault is not locked; `2` wrong usage. |
| `vault reset` | `0`, `1`, `2` | `0` done or there was no vault; `1` refused or cancelled; `2` wrong usage. |
| `vault purge` | `0`, `1` | `0` deleted; `1` cancelled, or there is no interactive terminal (nothing is deleted). |

## Agents and MCP servers

| Command | Codes | Meaning |
|---|---|---|
| `hook` | `0`, `1`, `2` | `0` the action is allowed, or blocked through the agent's deny answer on standard output (read it, see [Hooks](#hooks-read-the-answer-not-only-the-exit-code)); `2` the event cannot be read (empty input or not JSON); `1` unknown agent. |
| `shield` | `1` | `1` when no command is given or the program cannot be started; otherwise it ends when the wrapped server ends. |
| `mcp`, `secrets-mcp` | server | They exit when the server stops. |

## Logs and reports

| Command | Codes | Meaning |
|---|---|---|
| `evidence --verify` | `1` | `1` when the SHA-256 chain was changed. |
| `evidence --export` | `0`, `1`, `2` | npm package. `0` done; `1` the log could not be read to the end (the output is then incomplete), the output could not be written, the manifest could not be written, or the exported chain does not verify (the file is still written and says `Integrity: TAMPERED`); `2` `--output` is the evidence log itself, or a link or hard link to it, or `--format` is not `jsonl`, `csv`, `timesketch`, `timesketch-csv` or `ocsf`, or `--manifest` without `--output`, or `--include-preview` with `jsonl` or `csv`, or `FILE.manifest.json` already exists or is a link (`--manifest` never overwrites it). |
| `evidence pack` | `0`, `1`, `2` | npm package. `0` pack written; `1` the log could not be read or the pack could not be written (the message says the folder was not written when it was never created, and that it is incomplete when a partial folder remains), or the chain does not verify (the pack is still written and says so in `chain.json`); `2` `--out` is missing, or the folder exists and is not empty (or is not a folder, or is a link, or cannot be read), or a `--since` or `--until` that is not a real `YYYY-MM-DD` date, or `--since` after `--until`, or `--format` is not `jsonl` or `ocsf`. |
| `stats` | `0`, `2` | `0` done; `2` wrong usage. |
| `stats share on` | `1` | `1` when you do not confirm. |
| `report` | `0`, `2` | `0` done; `2` wrong usage. |

## zn Team

| Command | Codes | Meaning |
|---|---|---|
| `team` and `team status` | `0`, `1`, `2` | `0` done; `1` an error; `2` wrong usage. |
| `team join`, `team leave`, `team status-report` | `0`, `1`, `2` | `0` done; `1` an error, for example the vault is locked, or a joined machine has no policy yet; `2` wrong usage, for example no join token. |
| `team sync` | `0`, `1` | `0` a valid policy was applied and no upload failed; `1` when the policy is rejected, the machine was removed, the vault is locked, or an upload failed. |

With `ZN_LOCAL_ONLY` set, `team join`, `team sync`, `team leave` and `team status-report` do not run: they print that the variable is set and exit `1`. `team status` still works, because it only reads local files. See [the threat model](threat-model.md#local-only-mode-zn_local_only).

## The Python package

The Python package (`pip install zn-gate`) has a smaller command line than the npm package. Its commands are in [The Python package](cli.md#the-python-package); this is what they exit with:

| Command | Codes | Meaning |
|---|---|---|
| `test "<text>"` | `0`, `1` | `0` nothing was flagged; `1` the text was blocked or contains a secret. It does not run the self-test that `test` runs in the npm package. |
| `analyze "<text>"` | `0`, `2` | `0` the text is allowed; `2` the text is blocked; without a text, `2` (the npm package exits `1`). |
| `scan [path]` | `0`, `1`, `3` | `0` nothing found; `1` something was found or the path does not exist; `3` no file was read, or a file or folder could not be read (`--allow-partial` accepts the files it could not read; reading no file at all stays `3`). `--no-fail` exits `0` even when something is found, but not when the path does not exist (that is still `1`). |
| `evidence` | `0`, `1`, `2` | `0` done; `1` `--verify` found a changed SHA-256 chain or a cut-off last record, an export or a `pack` whose chain does not verify (the file or folder is still written and says so: `Integrity: TAMPERED` for an export, `chain.json` for a pack, the same as the npm package), or the export, the manifest or the pack was not saved (when the log cannot be read, the export and the pack write nothing and say so; when a file cannot be written, a partial pack folder can remain and the message says not to use it); `2` `--output` is the evidence log itself, or a link or hard link to it, or `--format` is not one of the formats listed, or `--manifest` without `--output`, or `--include-preview` with `jsonl` or `csv`, or `FILE.manifest.json` already exists or is a link; for `evidence pack`: `--out` missing, a folder that exists and is not empty (or is not a folder, or is a link, or cannot be read), a bad `--since` or `--until` date, `--since` after `--until`, or a `--format` other than `jsonl` or `ocsf`. |
| `status` | `0` | Always `0`. |
| `stats` | `0`, `2` | `0` done; `2` `--days` is out of range (1 to 90). |
| `check` | `0`, `1` | `0` the Python guard blocked or redacted the built-in fake secret and passed the harmless text; `1` it did not behave as expected, or the check could not run. It covers the Python guard only: for agent hooks, run the npm `check`. |
| The other commands on this page | `2` | They exist only in the npm package: the Python package prints a short note that points to it, then exits `2`. `help` does the same. (`--help` on such a command prints the note and exits `0`.) |

`version` exits `0` here as in the npm package, and `reach --history` is part of the Python package too (see [reach](reach.md#history-did-your-agents-keep-a-secret-of-yours)). A command neither package knows exits `1`.

## GitHub Action

The Action exposes the exit code of each step as an output. See [GitHub Action](github-action.md).

| Output | Codes | Meaning |
|---|---|---|
| `scan-exit-code` | `0`, `1`, `2`, `3` | `0` clean; `1` findings; `2` error; `3` no file was read, or a file or folder was not read; empty if the scan did not run. |
| `audit-exit-code` | `0`, `1`, `2` | `0` clean; `1` findings at or above the threshold; `2` error; empty if the audit did not run. |

With `fail-on-threat: 'false'` the exit codes stay `0`, so do not use these outputs to detect findings in report-only mode.

## Reading exit codes in a Makefile

`make` stops a target at the first command that exits with a non-zero code, and it does not say which code it was. To react to a code, save it with `$$?` and read it in the same shell command. This target treats the three non-zero codes of `scan` differently:

<!-- markdownlint-disable MD010 -->
```make
scan:
	@zn-gate scan . ; code=$$? ; \
	case $$code in \
	  0) echo "scan: clean" ;; \
	  1) echo "scan: findings, see the list above" ; exit 1 ;; \
	  3) echo "scan: not everything was read, see the output above" ; exit 1 ;; \
	  *) echo "scan: could not run (exit $$code), check the command" ; exit $$code ;; \
	esac
```
<!-- markdownlint-enable MD010 -->

- `0` means nothing was found and everything that matched was read, so the target passes.
- `1` means the scan found something (or the path does not exist). Fix the findings.
- `3` means no file was read, or a file or folder that should have been read was not. This is not a clean result. Fix the cause, or add `--allow-partial` to the `zn-gate scan` line if you accept the skipped files; with that flag a scan that found nothing exits `0`.
- `2` means the command itself was used wrongly, for example an unknown option or a `--format` that is not `text`, `json` or `github`. Fix the line, not the project.

Inside a Makefile every `$` is written `$$`, and each line of the recipe ends with a backslash so the whole `case` runs in one shell. See [Scan and review](#scan-and-review) for the codes of the other commands.
