# Example: reading a check output line by line

A walk through a sample `npx -y zn-gate check` output. The explanations come from the [full page](../check.md), which also lists every reason a line can give and how to repair it. The output below is a sample: your agents and lines will differ.

```text
zn-gate check: does zn stop your coding agent from reading a secret?

zn made a test folder with a fake key in a .env file and an ordinary file next to it, then asked
each agent's zn hook whether the agent may read them. This is what happened:

  OK Claude Code  blocked the .env file and allowed the ordinary file. Your agent would be told:
     "zn: ..."
     version 2.1.0, no tested version recorded
  -  Codex CLI    zn is not set up for this agent. To protect it, run `zn hooks install codex` in your own terminal.
     version 0.163.0, the version zn was last tested with
  -  Cursor       not found on this machine

Your agent cannot read secret files such as .env through these tools. Nothing was sent anywhere.
Not set up yet: Codex CLI. To add it, run `npx -y zn-gate init` in your own terminal: it shows each step and asks before it runs one.
If your agent needs a value from .env, keep it in zn's vault instead: `zn env shadow .env`.
More: https://usezn.com/docs/check

The test folder was deleted.

Decision time per tool call (last 100 calls, measured on this machine): p50 1.2 ms, p95 3.4 ms. Excludes process startup, writing the response, and saving stats and evidence.
Hooks: 1 OK, 0 stale, 0 broken. Run zn-gate check --hooks for details.
```

## The first lines

`zn-gate check: does zn stop your coding agent from reading a secret?` is the title. The two lines under it say what the check did: it made a temporary folder with a `.env` file that holds a fake key and an ordinary `README.txt`, and for each agent set up for your user, it asked zn's hook to let the agent read each file, the same way your agent asks. Nothing is sent over the network, no agent session is started and no setting changes. The folder is deleted at the end.

## The `OK` line

`OK Claude Code  blocked the .env file and allowed the ordinary file.`

`OK` means zn is protecting that agent. An agent counts as protected only when the `.env` file is blocked and the ordinary file is allowed. The line `"zn: ..."` under it is the text your agent is told when it tries to read the file.

## The version lines

`version 2.1.0, no tested version recorded`

Under an agent that is on this machine, a line gives the version that `<agent> --version` printed, compared with the version zn was last tested with. It can say that the version is the one zn was last tested with, that it is newer or older than that version, or that no tested version is recorded for that agent. When the version could not be read, it says `version: not found`. A version line is a note only: it does not make an agent protected or not protected. See [Agent versions](../check.md#agent-versions).

## The `-` lines

`-  Codex CLI    zn is not set up for this agent. ...`

`-` means zn is not set up for that agent, neither for your user nor in managed configuration, or only for one project. The line gives the command that sets it up for your user. If you only ran zn-gate with `npx`, that command starts with `npm install -g zn-gate`, because `zn hooks install` needs zn-gate installed for your user. Because an agent was found but not set up, the summary can also point to `npx -y zn-gate init`, which shows each step and asks before it runs one.

`-  Cursor       not found on this machine`

An agent that is not on this machine is listed as *not found on this machine*. There is nothing to do for it.

## The summary lines

`Your agent cannot read secret files such as .env through these tools. Nothing was sent anywhere.` is the summary, and `Nothing was sent anywhere` repeats that the check makes no network calls.

`Not set up yet: Codex CLI. ...` lists the agents that were found but not set up, and points to `npx -y zn-gate init`. It appears only when there is such an agent.

`If your agent needs a value from .env, ...` points to `zn env shadow .env`, which moves the values into zn's vault. See [If your agent needs a value from `.env`](../check.md#if-your-agent-needs-a-value-from-env).

`More: https://usezn.com/docs/check` links to the full page about the check.

`The test folder was deleted.` confirms that the temporary folder is gone. If it could not be deleted, the line says so; the folder holds only the fake key.

## The timing line

`Decision time per tool call (last 100 calls, measured on this machine): p50 1.2 ms, p95 3.4 ms. ...`

This is how long zn takes to decide each tool call your agent makes, as p50 and p95 of the last 100 calls on this machine. It is decision time only: it does not include process startup, writing the response to your agent, or saving stats and evidence. The test reads of the check itself are not counted. Until zn has checked a tool call, the line says `no data yet`. With `ZN_STATS=off` it says that nothing is measured.

## The hooks line

`Hooks: 1 OK, 0 stale, 0 broken. Run zn-gate check --hooks for details.` counts the installed zn hooks by state. `zn-gate check --hooks` lists each one. When no agent hook is installed, this line is left out.

## A line that would start with `X`

This sample has none. A line that starts with `X` and says **NOT protected** means zn is set up but would not protect the agent. It gives one reason and one repair. Run the repair in your own terminal, then run `npx -y zn-gate check` again. Every reason is explained in [What each NOT protected line means](../check.md#what-each-not-protected-line-means).

## The exit code

`zn-gate check` exits with 0 only when every agent that is set up for your user is protected.

## More

- [Check that it works](../check.md): the full page.
- [First project walkthrough](first-project-walkthrough.md)
