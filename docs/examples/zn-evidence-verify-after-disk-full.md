# Example: verify the decision log after a disk filled up

The disk of your computer was full for a while. Programs that were writing files at that moment can stop in the middle of a line, and the decision log of zn-gate is one such file. This page shows what `zn-gate evidence --verify` prints when the last record of the log was cut short, how that differs from a log that only lacks its last line, and what to do.

The log is the file `evidence.jsonl` in the `.zn` folder (see [files and folders](../files-and-folders.md)). The check only reads it: nothing is changed and nothing is sent anywhere. For every option, see the [command line reference](../cli.md#evidence).

The output below was printed on a test computer with a temporary home folder, which is shortened to `~`. The log held 8 records, and the cut was made by hand: 61 bytes were removed from the end of the file, which ends in the middle of the last record. It is shown as plain text, as it appears when the output is not a terminal: on a terminal that shows symbols, `[ok]` and `[x]` print as a lock, a check mark and a cross.

## 1. Run the check

```bash
zn-gate evidence --verify
```

On a whole log it prints:

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 8
  Integrity     : [ok] CHAIN INTACT (no record was changed or removed in the middle)
  Tip Hash      : 13dfbfe971a6d6e10403281b044abd0c9aa0bedd26a4ae5d9e6c0460cc020cab
  Note          : This does not prove the log was not cut short or rewritten as a whole. Keep the record count and the tip hash somewhere else and compare them later.

  Checkpoints   : Ledger has no signed checkpoints
```

After the cut, the same command ends with exit code `1`:

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 8
  Integrity     : [x] LAST RECORD INCOMPLETE: CUT OFF OR REMOVED (NOT VERIFIED)

  Details: Last record is incomplete: the write was cut off (for example by a crash or a full disk) or the end of the file was removed, so it cannot be verified at line 8: the line is not valid JSON.
  The first 7 records verified; the last line is incomplete (cut off by a crash, or removed by someone). To start a new log and keep the old file for review, move it aside (mv "<home>/.zn/evidence.jsonl" "<home>/.zn/evidence.damaged.jsonl"); the next event starts a new chain.
```

How to read it:

- `Total Records` counts the lines in the file, including the one that is cut short.
- `Integrity` says the last record is incomplete, and `Details` names the line (here line 8) and says that the first 7 records verified.
- A cut-off line looks like this: the record starts and never ends. It is not proof that someone changed the file. A crash or a full disk gives the same sign, and so does removing the end of the file by hand. A record that was edited reads `TAMPER DETECTED` with `hash mismatch` or `Broken chain link` instead.
- The records before the cut are still verified. The check does not say anything about what was lost after them.
- The last line of the output is the fix. It is the same message zn-gate prints on its own when it meets the damage (see [Troubleshooting](../troubleshooting.md#10-the-evidence-log--is-damaged)).

## 2. See that new decisions are not being recorded

While the last line is cut, zn-gate does not add records after it. It will not start a new chain by accident, so it tells you instead. Any command that writes a decision, such as `zn-gate check`, prints this on the error output:

```text
zn-gate: the evidence log <home>/.zn/evidence.jsonl is damaged (Malformed JSON in the last line: Unterminated string in JSON at position 459 (line 1 column 460)) Events are not being recorded. Run 'zn-gate evidence --verify' for details. To start a new log and keep the old file for review, move it aside (mv "<home>/.zn/evidence.jsonl" "<home>/.zn/evidence.damaged.jsonl"); the next event starts a new chain.
```

The messages show the full path of your log: `<home>` stands for your own home folder, so do not copy the command from the message as it is: use the one in step 3.

Your protection keeps working: the hooks still allow and block as before. Only the record of it is not written.

## 3. Move the old file aside

Run this in your own terminal. It does what the message says: it keeps the damaged file for review and lets zn-gate start a new log. On macOS and Linux:

```bash
mv ~/.zn/evidence.jsonl ~/.zn/evidence.damaged.jsonl
```

On Windows, in PowerShell:

```powershell
Move-Item "$HOME\.zn\evidence.jsonl" "$HOME\.zn\evidence.damaged.jsonl"
```

Then check again:

```bash
zn-gate evidence --verify
```

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 0
  Integrity     : [ok] CHAIN INTACT (no record was changed or removed in the middle)
  Tip Hash      : (none: the log is empty)
  Note          : This does not prove the log was not cut short or rewritten as a whole. Keep the record count and the tip hash somewhere else and compare them later.

  Checkpoints   : Ledger has no signed checkpoints
```

There is no log yet, so there are 0 records and no tip hash (it reads `(none: the log is empty)`). The next decision starts a new chain. The old file stays as `evidence.damaged.jsonl`, and you can open it in a text editor: every line before the cut is a complete record.

## When the last line is gone completely

If the whole last line is missing (and not a part of it), the log still verifies. This is the same log with its eighth line removed. Its tip hash is different from the one of the whole log, which is how a value you kept elsewhere shows the cut:

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 7
  Integrity     : [ok] CHAIN INTACT (no record was changed or removed in the middle)
  Tip Hash      : f6d93d110653f8c374b076e8ab5b6f590ebc91cafc2cc0099ffa3436d7dcd876
  Note          : This does not prove the log was not cut short or rewritten as a whole. Keep the record count and the tip hash somewhere else and compare them later.

  Checkpoints   : Ledger has no signed checkpoints
```

Each record holds a fingerprint of the one before it, so a log that loses records from its end is still a valid chain, only shorter. The check cannot tell you that something used to be there. If you know the log should hold more records than `Total Records` says, compare it with a copy.

## See also

- [Verify the decision log after a move](evidence-verify-after-restore.md): the same check after you copy the log to a new computer.
- [The decision log](evidence-example.md): what `zn-gate evidence` shows and what the counts mean.
- [Troubleshooting: the evidence log is damaged](../troubleshooting.md#10-the-evidence-log--is-damaged)
- [Command line reference](../cli.md#evidence): all options and exit codes.
- [All examples](README.md)
