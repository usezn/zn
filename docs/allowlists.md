# Allowlists: four things with one name

"Allowlist" is a word zn-gate and the agents it works with use for four different lists. They are kept in different places, edited with different commands, and each one allows something different. If you edit the wrong one, nothing you wanted changes.

| You want to... | The list | Where it lives | How you edit it |
|---|---|---|---|
| Let a secret be used with a host or a command | Allowed hosts and commands of a secret | In the vault, in the [`.zn` folder](files-and-folders.md#the-zn-folder) | `zn-gate secret allow` |
| Let one command reach some hosts when it runs with secrets | Egress allowlist of `zn run` | Nowhere: it is an option of one run | `zn-gate run --egress-allow` |
| Stop being asked about a package name | Package install allow list | `hooks.packageInstallAllow` in `~/.zn/config.json` | Edit the file |
| Let an MCP server start in your agent | MCP server allowlist of your agent | The agent's own settings, often managed by an organization | The agent's settings, not zn-gate |

A fifth list has a similar name and is often mixed up with these: `hooks.egressAllowHosts`, covered at the end.

## Allowed hosts and commands of a secret

**What it allows.** Which hosts and which commands may use a secret. Any other use is refused, and the value stays in the vault. This is the list that decides whether your agent can send `__ZN_GITHUB_TOKEN__` to a host, or run `psql` with a secret.

**Where it lives.** With the secret, in the encrypted vault. There is no file to edit by hand.

**How to edit it.**

```bash
zn-gate secret allow NAME --host api.example.com
zn-gate secret allow NAME --command psql
zn-gate secret list
```

`secret allow` adds to the lists; `--replace` swaps them. The vault asks you to confirm the change in its prompt. `secret list` shows the allowed hosts and commands of each secret, never the values. A command that is allowed still needs your approval the first time (`zn-gate secret approve`).

If your team uses [zn Team](team.md), a policy rule can narrow these lists for a secret (`allowHosts`, `allowCommands`). It can only remove entries from what you set, and it cannot add new ones.

**Details.** [Keep secrets out of your agent](secrets.md), [`secret allow` in the command reference](cli.md#secret-allow), and the example [Allow a secret for one command](examples/secret-allow-for-one-command.md).

## Egress allowlist of `zn run`

**What it allows.** The hosts one command may reach over HTTP(S) while it runs through `zn-gate run`. It is off unless you pass it. With it, a local proxy refuses every other host.

**Where it lives.** Nowhere. It is an option of a single run, so the next run starts without it.

**How to use it.**

```bash
zn-gate run --secrets NAME --egress-allow api.example.com:443 -- <command>
```

An entry is an exact host name or IP address, with an optional port. `api.example.com` does not allow `x.api.example.com`. It only covers programs that honour the proxy variables, so it is a guard for well-behaved tools, not a sandbox.

**Details.** [Egress allowlist for `zn run`](secrets.md#egress-allowlist-for-zn-run) and [`run` in the command reference](cli.md#run).

## Package install allow list

**What it allows.** Package names that the [package install check](package-install-check.md) should never question, even when the name looks like a well-known package or is new. It does not install anything and it does not approve a package as safe: it only stops the question.

**Where it lives.** The setting `hooks.packageInstallAllow` in `~/.zn/config.json`.

**How to edit it.** Edit the file. There is no command for it.

```json
{"hooks": {"packageInstallAllow": ["my-tool", "@my-company/*"]}}
```

An entry is a package name, and `@scope/*` covers a whole npm scope. PyPI names are compared after PyPI's own normalisation.

This is a different thing from the "allow list" the online mode uses to decide which install commands may be looked up on the registry. That one is built in and cannot be changed.

**Details.** [Allow a name](package-install-check.md#allow-a-name).

## MCP server allowlist of your agent

**What it allows.** Which MCP servers your coding agent is allowed to start. Claude Code, for example, can be set up by an organization to start only the servers on a list (`allowedMcpServers`, `managed-mcp.json`).

**Where it lives.** In the agent's own settings, not in zn-gate. On a managed computer an administrator controls it.

**How to edit it.** In the agent's settings or with your administrator. zn-gate has no command that edits this list. What it does is read it: `zn-gate status` and `zn-gate hooks install claude-code` tell you when the list stops zn's `secrets` MCP server from starting, and what to ask your administrator to add.

**Details.** The note on managed computers in [Keep secrets out of your agent](secrets.md). To pin the tools of an MCP server so that a change is noticed, see [`shield`](shield.md) (a different feature, with no allowlist).

## Not the same: hosts exempt from the personal-data check

`hooks.egressAllowHosts` in `~/.zn/config.json` lists hosts that the [personal-data check on network requests](egress-check.md) skips. It does not stop any request and does not limit what a command can reach. It is not the same as `--egress-allow`.

```json
{"hooks": {"egressAllowHosts": ["api.example.com", "*.example.org"]}}
```

## Which one do I need

- An agent was refused when it used a secret: allowed hosts and commands of the secret.
- A command must not reach any other host: `--egress-allow`.
- zn-gate keeps asking about a package you trust: `hooks.packageInstallAllow`.
- The `secrets` MCP server does not start in your agent: the agent's MCP allowlist.
