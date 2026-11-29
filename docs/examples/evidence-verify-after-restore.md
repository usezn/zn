# Example: verify the decision log after a move

You moved to a new computer and brought the old decision log with you, so you keep the history of what zn-gate decided there (see [setting up zn-gate on a new computer](moving-to-a-new-computer.md)). One command checks that the copy arrived whole and unchanged:

```bash
zn-gate evidence --verify
```

The log must sit where zn-gate looks for it: `evidence.jsonl` in the `.zn` folder (see [files and folders](../files-and-folders.md)). The check only reads that file: it recomputes the chain of fingerprints and compares each one with what the records hold. Nothing is sent anywhere.

The output below was printed on a test computer with a temporary home folder, so the folder name and the numbers are only examples. For every option, see the [command line reference](../cli.md#evidence).

## When the copy is fine

```text
Evidence log verified: 8 records, chain intact.
```

How to read it:

- The number is how many decisions the copied log holds.
- `chain intact` means every record's fingerprint matched the one before it, so the copy is complete and nothing in it was changed. The command ends with exit code `0`.

## When the check finds a break

If a line was cut off during the copy, or a record was edited, the fingerprints no longer match. The command ends with exit code `1` and names the first place that does not fit:

```text
The evidence log was changed or damaged at line 6: it does not match the line before it. This can be a broken file, not only tampering. To keep the old log and start a new one, move it aside: mv "/tmp/demo-home/.zn/evidence.jsonl" "/tmp/demo-home/.zn/evidence.damaged.jsonl".
```

How to read it:

- The sentence names the first line of the file that does not fit the chain (line 6). The records before it are still verified; the check says nothing about the lines after it.
- A cut-off line, an edited record and a removed record all read the same here, because the file cannot tell you which one happened. A broken file is as likely as tampering.
- The last part is the fix: keep the old file for review, move it aside with the command shown, and the next decision starts a new log. On Windows the message shows a `move` command instead of `mv`.
- zn does not repair a log, and your protection keeps working: only the record is in doubt. These steps are the ones in [Troubleshooting](../troubleshooting.md#10-the-evidence-log--is-damaged).

## What the check does not catch

The fingerprints find accidental or partial edits, such as a copy that stopped in the middle. They are not tamper-proof against someone who can write to the file and recalculates the whole chain.

## See also

- [The decision log](evidence-example.md): what `zn-gate evidence` shows and what the counts mean.
- [Setting up zn-gate on a new computer](moving-to-a-new-computer.md): what moves and what does not.
- [Command line reference](../cli.md#evidence): all options and exit codes.
