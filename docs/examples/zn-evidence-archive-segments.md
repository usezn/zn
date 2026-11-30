# Example: archive the decision log without breaking its chain

The decision log of zn-gate (`evidence.jsonl` in the `.zn` folder, see [files and folders](../files-and-folders.md)) only grows. zn-gate never rotates or deletes it by itself. When it gets large, or you want to keep a period apart, `zn-gate evidence archive` closes it in a file of its own and starts a new log that continues the same hash chain. Nothing is deleted and nothing is sent anywhere. For every option, see the [command line reference](../cli.md#evidence).

Both the npm and the PyPI package write and read the same files, so one package can verify what the other archived. Both packages must be 1.19.0 or later (the minimum that reads a segmented log); an older version reads a log that starts after an archive as broken at line 1, because it does not know the `segment-open` record.

## 1. When to archive

`zn-gate evidence` (the counts and the last records) and `zn-gate evidence --verify` print one line when the live log is over 100 MB or its first record is more than 90 days old:

```text
Notice: the evidence log is 112 MB and 94 days old. Archive it with: zn-gate evidence archive (nothing is deleted and the chain continues in the new log).
```

The notice is only a suggestion. zn-gate never archives by itself, so a hook is never slowed down by it.

## 2. Archive

```bash
zn-gate evidence archive
```

While no other process is writing to the log, zn-gate checks the chain of the log (it refuses to archive a log that does not verify, and changes nothing), then:

- moves the log to `.zn/evidence-archive/<timestamp>.jsonl` (the folder is private to you, the file is readable only by you);
- writes `<timestamp>.manifest.json` next to it;
- starts a new `evidence.jsonl` whose first record has the phase `segment-open`. Its `prev_hash` is the last hash of the archived segment, so the chain goes on as one chain.

A process that writes a record while this happens waits for the lock and then writes into the new log: no record is lost or written twice. A hook waits at most 2 seconds for the lock, as for any busy lock; archiving only hashes the file while it holds the lock, which is far shorter than that for a log of ordinary size.

The manifest holds `format_version` (1), `file`, `count` (records), `tip_hash` (the hash of the last record), `first_prev_hash`, `sha256` and `bytes` of the archived file, the `first_timestamp` and `last_timestamp`, and `archived_at`.

## 3. Verify

```bash
zn-gate evidence --verify
zn-gate evidence --verify --all
```

- `--verify` checks the live log. Because it starts with `segment-open`, it also needs the manifest whose `tip_hash` is that record's `prev_hash`. If the manifest is missing or does not match, the check fails (exit `1`) and says that no archive manifest with that tip hash was found.
- `--verify --all` also walks every archived segment, oldest first. A segment whose file hash differs from its manifest, whose chain is broken, whose count or last hash differ from the manifest, or that is missing, makes the check fail, and the message names the segment.

Keep the archive folder together: the files in it are what `--verify --all` checks. Whoever controls your `.zn` folder can rewrite both the logs and the manifests, so for proof that holds against that person, also keep the printed `Tip hash` somewhere else.

## 4. Export and pack across segments

```bash
zn-gate evidence --export --include-archive --output all.jsonl
zn-gate evidence pack --out DIR --include-archive
```

Without `--include-archive` an export or a pack covers the live log only. With it, the archived segments come first and the live log last, as one chain, and each archived file is checked against its manifest before it is read.

## 5. Logs you archived by hand

If you copied or moved the log yourself before this command existed, that file is a separate chain that starts at the beginning, and the new log started again from the beginning. Verify the old file on its own. They are not linked, and `--verify --all` does not know about them.
