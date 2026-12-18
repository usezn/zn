# Example: verify the decision log after a move

You moved to a new computer and brought the old decision log with you, so you keep the history of what zn-gate decided there (see [setting up zn-gate on a new computer](moving-to-a-new-computer.md)). One command checks that the copy arrived whole and unchanged:

```bash
zn-gate evidence --verify
```

The log must sit where zn-gate looks for it: `evidence.jsonl` in the `.zn` folder (see [files and folders](../files-and-folders.md)). The check only reads that file: it recomputes the chain of fingerprints and compares each one with what the records hold. Nothing is sent anywhere.

The output below was printed on a test computer with a temporary home folder, so the folder name and the numbers are only examples. It is shown as plain text, as it appears when the output is not a terminal: on a terminal that shows symbols, `[ok]` and `[x]` print as a lock, a check mark and a cross. For every option, see the [command line reference](../cli.md#evidence).

## When the copy is fine

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 8
  Integrity     : [ok] CHAIN INTACT (no record was changed or removed in the middle)
  Tip Hash      : 13dfbfe971a6d6e10403281b044abd0c9aa0bedd26a4ae5d9e6c0460cc020cab
  Note          : This does not prove the log was not cut short or rewritten as a whole. Keep the record count and the tip hash somewhere else and compare them later.
```

How to read it:

- `Ledger Path` is the file that was checked.
- `Total Records` is how many decisions the copied log holds.
- `CHAIN INTACT` means every record's fingerprint matched the one before it, so nothing in the middle of the copy was changed or removed. To know the copy is complete, compare `Total Records` and `Tip Hash` with the values you noted from the original: a copy that stopped cleanly after a whole record still passes the check. The command ends with exit code `0`.

## When the check finds a break

If a line was cut off during the copy, or a record was edited, the fingerprints no longer match. The command ends with exit code `1` and names the first place that does not fit:

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 8
  Integrity     : [x] TAMPER DETECTED AT RECORD 5

  Details: Tamper detected at line 6 (record ev_example_5): hash mismatch. The content of this log was altered!
  To start a new log and keep the old file for review, move it aside (mv "<home>/.zn/evidence.jsonl" "<home>/.zn/evidence.damaged.jsonl"); the next event starts a new chain.
```

How to read it:

- `Integrity` names the first record that does not fit the chain, counting from 0. `Details` names the same place as a line in the file (line 6) and what is wrong with it.
- The `Details` text tells you which of the three breaks it found. `Malformed JSON at line ...` means the file was cut short or a line is half written. `Broken chain link at line ...` means a record was edited or removed. `Tamper detected at line ...` means the content of a record was changed after it was written.
- The last line is the fix, and it is the same message zn-gate prints when it finds the damage while writing: keep the old file for review, move it aside, and the next decision starts a new log. In the message, `<home>` stands for your home folder. On macOS and Linux run `mv ~/.zn/evidence.jsonl ~/.zn/evidence.damaged.jsonl`; on Windows, in PowerShell, run `Move-Item "$HOME\.zn\evidence.jsonl" "$HOME\.zn\evidence.damaged.jsonl"`.
- zn does not repair a log, and your protection keeps working: only the record is in doubt. These steps are the ones in [Troubleshooting](../troubleshooting.md#10-the-evidence-log--is-damaged).

## What the check does not catch

The fingerprints find accidental or partial edits, such as a copy that stopped in the middle. They are not tamper-proof against someone who can write to the file and recalculates the whole chain.

## See also

- [The decision log](evidence-example.md): what `zn-gate evidence` shows and what the counts mean.
- [Setting up zn-gate on a new computer](moving-to-a-new-computer.md): what moves and what does not.
- [Command line reference](../cli.md#evidence): all options and exit codes.
