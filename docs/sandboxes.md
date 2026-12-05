# zn-gate inside a sandbox

A sandbox runs your coding agent in a container or a small virtual machine that has its own files, processes and network. The sandbox is the outer wall. zn-gate is the layer that decides, action by action, what the agent is allowed to do inside that wall: which shell commands run, which files it may read or write, which tool calls go through.

This page explains how the two fit together, what each one covers, and how to set zn-gate up inside a sandbox. It covers two sandboxes:

- **Docker Sandboxes** (`sbx`, from Docker), which runs an agent in an isolated sandbox with its own Docker engine.
- **Eclipse Enclave** (`enclave`, from the Eclipse Foundation), which runs an agent in a container for each session.

For a plain install on your own machine, see [Editors and coding agents](editors/README.md) and [First 5 minutes](first-5-minutes.md).

**Status.** The steps below are written from the zn-gate command line and from each sandbox's published documentation. Neither sandbox documents a hook or plugin point for zn-gate, so the steps rely on zn-gate's normal Claude Code install running inside the sandbox. Read the "Limits" section before you rely on it. The page will say which steps have been run end to end.

## Where zn-gate runs

zn-gate's hooks run in the same place as the agent. The agent's hooks are read from the agent's own settings, and those settings live inside the sandbox. So zn-gate has to be installed inside the sandbox too. Installing it on your host does not protect an agent that runs in a sandbox, and installing it only in the sandbox does not protect your host from an agent you run outside one.

<!-- TODO(diagram): animated SVG (diagram pipeline, see ops/diagrams). Three boxes left to right:
"Your computer (host)" with the sandbox tool (sbx or enclave) at the top;
"Sandbox" box containing "Coding agent" -> "Tool call" -> "zn-gate hook (PreToolUse, PostToolUse)";
under the sandbox box, "Sandbox boundary: own files, own processes, network policy".
Arrow from the sandbox boundary to "Internet" with a label "allowed hosts only".
Brand colours, Inter font, Tabler icons. Also export a static PNG for X. -->

For each tool call the agent makes, Claude Code runs zn-gate's `PreToolUse` hook first. The hook answers allow or block. If the agent reads its output, the `PostToolUse` hook removes secret values from what the model sees. Both hooks run inside the sandbox, so they see exactly what the agent sees.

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
- **Removes secrets from tool output.** A secret that a command prints is replaced before the model reads it.
- **Keeps a local decision log.** Each block is written to `evidence.jsonl` in the zn-gate folder (`~/.zn` unless `ZN_HOME` names another one), so you can review what the agent tried.

The sandbox does not do these things by itself. A sandbox that allows a network host still lets the agent send data to that host. zn-gate's cloud check, which is off by default, is a separate opt-in and needs that host to be allowed too.

## Set up Docker Sandboxes

Docker's [install page](https://docs.docker.com/ai/sandboxes/install/) lists Ubuntu 24.04 or later as the supported Linux path, and Windows 11 and macOS Sonoma or later (Apple silicon) for the other systems. Local sandboxes need KVM on Linux or Windows Hypervisor Platform on Windows.

1. **Install `sbx` and sign in to Docker** as the Docker Sandboxes page describes.

1. **Start a sandbox for your project** from the project folder:

   ```bash
   cd ~/my-project
   sbx run --name my-project claude
   ```

   The first run pulls the agent image. Your current folder is mounted into the sandbox.

1. **Install zn-gate inside the sandbox**, before the agent does any work. Open a shell in the sandbox and run:

   ```bash
   npm install -g zn-gate
   zn-gate hooks install claude-code
   zn-gate check
   ```

   `zn-gate check` reports whether the Claude Code hooks block the test file. Run it in the sandbox, not on your host.

<!-- TODO(verify): the exact command to open a shell in a running sbx sandbox is not on the pages read so far. Confirm it on a real install before publishing this step. -->

1. **Pick a network policy** that covers the registries your project needs, for example `sbx policy allow network registry.npmjs.org`. Keep `Locked Down` if you want the agent to reach only the hosts you list.

To undo: remove the hooks inside the sandbox with `zn-gate hooks uninstall claude-code`, or remove the sandbox with `sbx rm <name>`, which deletes everything inside it, including the decision log. Export the log first with `zn-gate evidence --export` if you want to keep it.

## Set up Eclipse Enclave

Eclipse's [getting started page](https://enclave.eclipse.dev/docs/getting-started) lists Linux, macOS and Windows through WSL2. Enclave uses Docker as its container backend and needs Git, because it runs inside a git repository.

1. **Install Enclave** with the package for your system, as the getting-started page describes, then run `enclave` once inside a git repository and choose the agent (Claude Code is built in).

1. **Keep the zn-gate settings inside the container.** Enclave can copy a short list of files from your host `~/.claude` folder into the container, including `settings.json`. zn-gate's hooks use paths on your host, and those paths may not exist in the container, so do not rely on the copy. Put the Claude Code settings for the container in `~/.config/enclave/tools/claude/settings.json`, which the page says becomes `~/.claude/settings.json` inside the container.

<!-- TODO(verify): Enclave's pages do not say how zn-gate itself gets into the container image. Until an end-to-end run confirms it, this step is not verified; do not describe Enclave as protected by zn-gate until it is. -->

1. **Limit the network** to the hosts the project needs with `enclave --allow-domain <domain>` or the `allow_domains` key in the project configuration. Enclave's configuration page says the project file lives outside the repository, so a repository cannot widen its own allowlist.

Enclave's QEMU backend is experimental and runs without network restrictions. Do not use it with zn-gate as a network boundary.

## Limits

- **zn-gate sees the agent's tool calls, not everything in the sandbox.** A program that the sandbox starts outside the agent, or one the agent starts through a path the hooks do not cover, is not checked. The sandbox is still what stops those.
- **A hook that fails blocks the call.** zn-gate's default is to fail closed. If the hook cannot start, the call is refused and the agent is told why.
- **Settings can be overwritten.** If the sandbox copies or resets the agent's settings, the zn-gate hooks can disappear. Run `zn-gate check` after each sandbox start.
- **Per-sandbox state.** Hooks, the decision log and the zn-gate vault live inside the sandbox. Removing the sandbox removes them.
- **Not a replacement for the sandbox.** zn-gate is a guardrail for the agent's own tools. It does not limit what a permitted program can do, and it is not an isolation boundary. Keep the sandbox's network policy on.

## Related

- [Editors and coding agents](editors/README.md)
- [Check that it works](check.md)
- [Destructive commands](destructive-commands.md)
- [Threat model](threat-model.md)
- [Command line reference](cli.md)
