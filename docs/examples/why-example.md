# Example: explain a block with `zn-gate why`

A worked example of `zn-gate why`, which explains, in plain words, one block from the local evidence log. The output below was printed on a test computer with a temporary home folder and no network, so the ids and the times are only examples. For every option and exit code, see the [command line reference](../cli.md#why).

`zn-gate why` only reads the log (`~/.zn/evidence.jsonl`). It changes nothing and uses no network.

## Goal

Your agent was stopped and you want to know, in plain words, what was stopped, which rule did it, and what you can do next.

## Explain the last block

```bash
zn-gate why
```

With no id, it explains the last block in the log. On the test computer, the log held only the blocks of the [`zn-gate check`](../cli.md#check) demo, so the output was:

```text
zn blocked this at 2026-11-12T11:02:58.775Z (UTC).
  Record:  ev_mwdfvphz_1429edbe
  What:    a tool call, checked by the zn hook before it ran, tool "read" (agent: zcode)
  Preview: {"event":"pre_tool","tool":"read","kinds":[]}   (as stored in the log, with secrets already removed)
  Rule:    hook-pre_tool-policy - One of the checks of the zn hooks (before the agent ran a tool)

Why it matters: zn stops an action that could expose secrets, damage the machine, change how zn runs, or leak data. The log does not keep which of these checks fired.

The log does not say which check it was, so no single command can be given. The message your agent received names it; see docs/troubleshooting.md, "Block and warn reasons, by family".
Who decides: Depends on the check: some actions only you may run in your own terminal, and some zn never lets an agent do.

Missing from the log: which check of the hook fired.
```

How to read it:

- The first line says when the block happened, in UTC time.
- `Record` is the id of this entry in the log. You can use it to explain the same entry again later.
- `What` says what was stopped: here the agent wanted to use its `read` tool, and the zn hook checked that before the tool ran. The name of the agent is in parentheses.
- `Preview` is the short text the log already holds, with any secrets removed. zn-gate does not show more than that.
- `Rule` is the rule that stopped the action, with a short description.
- `Why it matters` says, in one or two sentences, what could go wrong if the action went through.
- The next lines say what you can do. For some rules there is one command you can run in your own terminal to go on. Here there is none, because the log does not say which check of the hook fired. The message your agent received names it; look it up in [Block and warn reasons, by family](../troubleshooting.md#block-and-warn-reasons-by-family).
- `Who decides` says whether you may allow the action yourself, or whether zn-gate never lets an agent do it.
- `Missing from the log` names what the log did not keep. zn-gate says this instead of guessing.

For a block that does come with a command, such as a secret value or a changed MCP tool, see [Allow a blocked action after `zn why`](zn-why-allow-command.md).

## Explain an older block by its id

To explain an entry other than the last one, find its `id` in the exported log:

```bash
zn-gate evidence --export
```

Each line is one record, and its first field is the id, for example `"id":"ev_mwdfvph4_954e4e6a"`. Pass that id to `why`:

```bash
zn-gate why ev_mwdfvph4_954e4e6a
```

The output has the same parts as above, for that record. See [the decision log](evidence-example.md) for more about the log itself.

## When there is nothing to explain

On a computer where nothing has been blocked yet, the log does not exist:

```text
zn why: there is no evidence log yet, so no block has been recorded on this computer.
```

An id that is not in the log gives:

```text
zn why: no record with the id "ev_example_0000" in the evidence log.
```

Both end with exit code `1`. More than one id is wrong usage and ends with exit code `2`. A clear explanation ends with exit code `0`.

## More

- [`why` in the CLI reference](../cli.md#why)
- [Exit codes](../exit-codes.md)
- [Example: one blocked command, from the agent to `zn why`](why-blocked-walkthrough.md)
