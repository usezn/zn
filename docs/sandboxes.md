# zn-gate inside a sandbox

A sandbox runs your coding agent in a container or a small virtual machine that has its own files, processes and network. The sandbox is the outer wall. zn-gate is the layer that decides, action by action, what the agent is allowed to do inside that wall: which shell commands run, which files it may read or write, which tool calls go through.

This page explains how the two fit together, what each one covers, and how to set zn-gate up inside a sandbox. It covers two sandboxes:

- **Docker Sandboxes** (`sbx`, from Docker), which runs an agent in an isolated sandbox with its own Docker engine.
- **Eclipse Enclave** (`enclave`, from the Eclipse Foundation), which runs an agent in a container for each session.

For a plain install on your own machine, see [Editors and coding agents](editors/README.md) and [First 5 minutes](first-5-minutes.md).

**Status.** Neither sandbox documents a hook or plugin point for zn-gate, so the steps rely on zn-gate's normal Claude Code install running inside the sandbox. What has been checked so far, and what has not:

- **Checked:** installing `sbx` on Ubuntu 24.04 with KVM, `sbx policy init balanced`, opening a shell in a sandbox with `sbx exec` (checked against `sbx` v0.55.0), and installing zn-gate on the host, where `zn-gate analyze` blocks a sensitive-file sample.
- **Not verified end to end:** running the zn-gate steps inside a sandbox, and everything about Eclipse Enclave. Those steps are written from the zn-gate command line and the sandboxes' published documentation. They are marked below.

Read the "Limits" section before you rely on any of it.

## Where zn-gate runs

zn-gate's hooks run in the same place as the agent. The agent's hooks are read from the agent's own settings, and those settings live inside the sandbox. So zn-gate has to be installed inside the sandbox too. Installing it on your host does not protect an agent that runs in a sandbox, and installing it only in the sandbox does not protect your host from an agent you run outside one.

<picture><source media="(prefers-color-scheme: dark)" srcset="diagrams/sandbox-boundary-animated-dark.svg"><img alt="Diagram. On your computer, a sandbox tool (sbx or Enclave) starts a sandbox. Inside the sandbox, the coding agent makes a tool call, and the zn-gate hook (PreToolUse and PostToolUse) checks it. The sandbox boundary gives it its own files, its own processes and a network policy. Traffic from the sandbox to the internet follows the network policy (sbx policy). Check the effective rules with sbx policy ls, because agent kits can add allow rules. Enclave's QEMU backend has no network restrictions." src="diagrams/sandbox-boundary-animated-light.svg" width="800"></picture>

For each tool call the agent makes, Claude Code runs zn-gate's `PreToolUse` hook first. The hook answers allow or block. After the tool runs, for the tools the hook covers, the `PostToolUse` hook replaces secret values in the tool's output with markers, so the model sees the replaced text (see the scrubber row in [Limits at a glance](compat.md#limits-at-a-glance) for the tools covered in each agent). Both hooks run inside the sandbox, so they see exactly what the agent sees.

## What the sandbox already enforces

| Protection | Docker Sandboxes | Eclipse Enclave |
|---|---|---|
| Separate files and processes from your computer | Yes: the sandbox has its own filesystem, and by default your current folder is mounted read-write | Yes: each session runs in its own container; your current checkout is mounted |
| Separate Docker engine | Yes: each sandbox has its own Docker daemon | Not stated in its docs |
| Network allowlist | Yes: the policy presets `Balanced` and `Locked Down`, changed with `sbx policy allow network <host>` | Yes, with the Docker backend: a gateway allows listed domains (`allow_domains`) and logs blocked lookups |
| Credential handling | Claude subscription login stays on the host; API keys and GitHub tokens are stored with `sbx secret set` | Declared secrets are masked and injected only for allowed hosts; other credentials appear as files or environment variables inside the container |

## What zn-gate adds

The sandbox limits where the agent can reach. zn-gate looks at what the agent is about to do, inside that space:

- **Blocks reads of secret files.** `.env` files with real values, `~/.aws/credentials`, `~/.ssh/id_*` and similar are refused before the agent reads them.
- **Blocks destructive shell commands.** Commands of the shape that wipes a home folder or a disk are refused. See [Destructive commands](destructive-commands.md).
- **Removes secrets from the output of the tools it covers.** In Claude Code that is the shell tools (Bash, PowerShell), Read, Grep, LSP, WebFetch, MCP tools and MCP resources, and the Monitor tool through a streaming filter. A secret in that output is replaced before the model reads it. Output of tools outside that list is not scrubbed. See [Limits at a glance](compat.md#limits-at-a-glance).
- **Keeps a local decision log.** Each block is written to `evidence.jsonl` in the zn-gate folder (`~/.zn` unless `ZN_HOME` names another one), so you can review what the agent tried.

The sandbox does not do these things by itself. A sandbox that allows a network host still lets the agent send data to that host. zn-gate's cloud check, which is off by default, is a separate opt-in and needs that host to be allowed too.

## Set up Docker Sandboxes

Docker's [install page](https://docs.docker.com/ai/sandboxes/install/) lists Ubuntu 24.04 or later as the supported Linux path, and Windows 11 and macOS Sonoma or later (Apple silicon) for the other systems. Local sandboxes need KVM on Linux or Windows Hypervisor Platform on Windows.

1. **Install `sbx`.** Follow Docker's install page above. On Ubuntu 24.04 with KVM, this command installed `sbx` v0.55.0 in our check (the install log shows the `docker-sbx` package):

   ```bash
   curl -fsSL https://get.docker.com | sudo SBX=1 sh
   ```

   On other systems, use the method on Docker's install page.

1. **Sign in to Docker.** A sign-in is required to run and manage sandboxes:

   ```bash
   sbx login
   ```

   In CI, or anywhere without a browser, pass a Docker access token on standard input:

   ```bash
   echo "$DOCKER_PAT" | sbx login --username <user> --password-stdin
   ```

   `sbx policy init balanced` works without an account. `sbx policy ls` and the commands that talk to the sandbox daemon need the sign-in.

1. **Create or start a sandbox for your project** from the project folder:

   ```bash
   cd ~/my-project
   sbx create --name my-project claude .
   ```

   The name is what the later commands use, so keep it the same in each one. Without `--name`, `sbx` picks a name for you: run `sbx ls` to see it. To use another folder, replace `.` with its path. Add `--no-input` to skip prompts in scripts. `sbx run --name my-project claude` also works and starts the agent right away. The first run pulls the agent image. Your project folder is mounted into the sandbox.

   For example, to list your sandboxes, create one for another folder without prompts, or create one and start the agent in one step:

   ```bash
   sbx ls
   sbx create --name my-project --no-input claude /path/to/my-project
   sbx run --name my-project claude
   ```

1. **Open a shell in the sandbox:**

   ```bash
   sbx exec -it my-project bash
   ```

   For a root shell, or a root command, add `-u root`: `sbx exec -u root my-project <command>`. This command was checked against `sbx` v0.55.0. For example, to run one command as root:

   ```bash
   sbx exec -u root my-project whoami
   ```

1. **Install zn-gate inside the sandbox**, before the agent does any work. In that shell, run:

   ```bash
   npm install -g zn-gate
   zn-gate hooks install claude-code
   zn-gate check
   ```

   `zn-gate check` reports whether the Claude Code hooks block the test file. Run it in the sandbox, not on your host.

   > **Not verified end to end.** Installing zn-gate on the host was checked: `zn-gate analyze` blocks a sensitive-file sample. These three commands, run inside a sandbox, have not been run end to end yet. Run `zn-gate check` in the sandbox yourself before you trust it.

1. **Pick a network policy** that covers the registries your project needs, for example `sbx policy allow network registry.npmjs.org`. `Locked Down` starts without the Balanced baseline, but an agent kit can still add its own network allow rules, so it is not guaranteed to reach only the hosts you list. Before you rely on a strict allowlist, check the effective policy with `sbx policy ls` (it needs the Docker sign-in). For example, to start from the Balanced preset with `sbx policy init balanced` (the command listed under **Checked** at the top of this page; it needs no sign-in), allow the npm registry and then list the rules that apply:

   ```bash
   sbx policy init balanced
   sbx policy allow network registry.npmjs.org
   sbx policy ls
   ```

To undo: remove the hooks inside the sandbox with `zn-gate hooks uninstall claude-code`, or remove the sandbox with `sbx rm <name>`, which deletes everything inside it, including the decision log. Export the log first with `zn-gate evidence --export --output <file>` if you want to keep it (see [`evidence`](cli.md#evidence)). For example, inside the sandbox, write the export to a folder that stays on your host, such as the mounted project folder:

```bash
zn-gate hooks uninstall claude-code
zn-gate evidence --export --output /path/to/my-project/zn-evidence.jsonl
```

Then, on your host, remove the sandbox:

```bash
sbx rm my-project
```

## Set up Eclipse Enclave

Eclipse's [getting started page](https://enclave.eclipse.dev/docs/getting-started) lists Linux, macOS and Windows through WSL2. Enclave uses Docker as its container backend and needs Git, because it runs inside a git repository.

1. **Install Enclave** with the package for your system, as the getting-started page describes, then run `enclave` once inside a git repository and choose the agent (Claude Code is built in):

   ```bash
   cd /path/to/my-repo
   enclave
   ```

1. **Keep the zn-gate settings inside the container.** Enclave can copy a short list of files from your host `~/.claude` folder into the container, including `settings.json`. zn-gate's hooks use paths on your host, and those paths may not exist in the container, so do not rely on the copy. Put the Claude Code settings for the container in `~/.config/enclave/tools/claude/settings.json`, which the page says becomes `~/.claude/settings.json` inside the container. For example, from a settings file you prepared for the container:

   ```bash
   mkdir -p ~/.config/enclave/tools/claude
   cp /path/to/container-settings.json ~/.config/enclave/tools/claude/settings.json
   ```

   > **Not verified.** Enclave's pages do not say how zn-gate itself gets into the container image, and this setup has not been run end to end. Do not treat an Enclave session as protected by zn-gate until you have confirmed it with `zn-gate check` inside the container.

1. **Limit the network** to the hosts the project needs with `enclave --allow-domain <domain>` or the `allow_domains` key in the project configuration. Enclave's configuration page says the project file lives outside the repository, so a repository cannot widen its own allowlist. For example, to start a session that allows the npm registry:

   ```bash
   enclave --allow-domain registry.npmjs.org
   ```

Enclave's QEMU backend is experimental and runs without network restrictions. Do not use it with zn-gate as a network boundary.

## Limits

- **zn-gate sees the agent's tool calls, not everything in the sandbox.** A program that the sandbox starts outside the agent, or one the agent starts through a path the hooks do not cover, is not checked. The sandbox is still what stops those.
- **A hook that fails to start is not the same in every agent.** In Claude Code, a hook command that cannot start (for example, Node.js is missing) is a non-blocking error, and the call goes ahead. zn-gate closes that gap with a launcher script in a user install (and a start guard in a project install) that answers a hook that cannot run with a block. That applies to the install made by `zn-gate hooks install claude-code`, but it has not been checked inside a sandbox. Hooks written by older zn-gate versions behave differently per agent. See [the threat model](threat-model.md) and [If your agent blocks every prompt](compat.md#if-your-agent-blocks-every-prompt).
- **Settings can be overwritten.** If the sandbox copies or resets the agent's settings, the zn-gate hooks can disappear. Run `zn-gate check` after each sandbox start.
- **Per-sandbox state.** Hooks, the decision log and the zn-gate vault live inside the sandbox. Removing the sandbox removes them.
- **Not a replacement for the sandbox.** zn-gate is a guardrail for the agent's own tools. It does not limit what a permitted program can do, and it is not an isolation boundary. Keep the sandbox's network policy on.

## Related

- [Editors and coding agents](editors/README.md)
- [Check that it works](check.md)
- [Destructive commands](destructive-commands.md)
- [Threat model](threat-model.md)
- [Command line reference](cli.md)
