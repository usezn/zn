# Example: zn-gate in a dev container or Codespaces

A dev container runs your editor's terminal, and the coding agent you start in it, inside a Docker container. zn-gate's hooks run in the same place as the agent and read the agent's own settings, so zn-gate has to be installed inside the container. Installing it on your computer does not cover an agent that runs in the container. The same idea is explained for sandboxes in [zn-gate inside a sandbox](../sandboxes.md#where-zn-gate-runs).

All names here are made up. Run the `zn` commands in your own terminal, not through your agent.

## What was tested

- **Checked:** the `devcontainer.json` below is valid JSON. `npm install -g zn-gate` and the hook commands were run on Linux with Node.js 24, with zn-gate 1.18.0, in a throwaway home folder: with and without a terminal, and after the home folder was removed to imitate a rebuild.
- **Not checked:** the file has not been run in Docker, with the Microsoft image named in it, in VS Code or in GitHub Codespaces. Where this page says what a container or Codespaces does, it is from their documentation, not from a test here.

## The file

Save this as `.devcontainer/devcontainer.json` in your repository:

```json
{
  "name": "my-project with zn-gate",
  "image": "mcr.microsoft.com/devcontainers/javascript-node:22-bookworm",
  "postCreateCommand": "npm install -g zn-gate"
}
```

- `image` is a Node.js image from the dev containers project. zn-gate needs Node.js 18 or later; use any image that has Node.js and npm.
- `postCreateCommand` runs once each time the container is created, which includes a rebuild. It is the same install command as in the [README](../../README.md): `npm install -g zn-gate`.
- If npm prints an `install-scripts` warning, a first install can ignore it. If the install fails with `EACCES`, see the fix in the README, and do not use `sudo`.

## Install the hooks

`zn hooks install` asks you to confirm in a terminal, so it cannot run from `postCreateCommand`. Run without a terminal, it stops and does nothing:

```text
zn hooks: Not allowed: zn hooks install needs an interactive terminal. Open a terminal window yourself and run it there.
```

(exit code `77`). After the container is created, open a terminal in it and run:

```bash
zn hooks install claude-code
zn hooks install claude-code --project
zn check --hooks
```

Use the name of your agent in place of `claude-code`; the list is in the [command reference](../cli.md#hooks-install). `check --hooks` should end with `0 stale, 0 broken`.

## What stays after a rebuild

| What | Where | After a rebuild |
| --- | --- | --- |
| Hooks written with `--project` | `.claude/settings.json` (or your agent's project file) in the repository | Still there. They run `zn` from the PATH, so the `postCreateCommand` install is what makes them work again. |
| zn-gate itself | The container's global npm folder | Reinstalled by `postCreateCommand`. |
| Hooks written for your user | The container's home folder (for Claude Code, `~/.claude/settings.json`) | Gone: a rebuild makes a new container with a new home folder. Run `zn hooks install <agent>` again. |
| Hook launchers, the vault, `evidence.jsonl` and `audit.jsonl` | `~/.zn` in the container's home folder | Gone, in the same way. Secrets you stored in the container's vault have to be stored again. Do not keep the only copy of a secret there. |

Without a rebuild (stopping and starting the same container, or a codespace) the container's files are kept, according to the dev containers and Codespaces documentation, and nothing needs to be done again. After a rebuild, run `zn check --hooks`: it lists what is missing, and with project hooks in the repository it still shows those as `OK`.

The shared `--project` hooks cover everyone who opens the repository in a dev container built from your file, because the file installs zn-gate for them. People who open the project outside the container need zn-gate installed on their own computer.

## What zn-gate cannot see from inside the container

- An agent that runs outside the container (on your computer, in another terminal, or in a cloud service) does not read the container's settings, so these hooks do not apply to it. Set zn-gate up where that agent runs.
- Files and commands of the host are out of reach of the container's hooks, and the other way round: your host's hooks and vault are not visible inside the container.
- zn-gate decides about actions the agent takes. It is not a container boundary: what the container can reach, such as the network and mounted folders, is set by Docker or by Codespaces, not by zn-gate.

## Codespaces

GitHub Codespaces builds a codespace from `.devcontainer/devcontainer.json` in the repository, so the file above is what it uses. Open a terminal in the codespace and run the three commands from "Install the hooks". Rebuilding the codespace behaves like the rebuild above. This page has not been tested in Codespaces.

## Remove it

Run `zn hooks uninstall <agent>` and `zn hooks uninstall <agent> --project` before you remove the program, then delete the `postCreateCommand` line and rebuild. See [Remove zn-gate](../uninstall.md).

## More

- [zn-gate inside a sandbox](../sandboxes.md)
- [Files and folders zn-gate reads or writes](../files-and-folders.md)
- [`hooks install` in the command reference](../cli.md#hooks-install)
