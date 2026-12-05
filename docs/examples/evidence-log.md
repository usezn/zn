# The local evidence log in practice

Three everyday tasks with the local evidence log of zn-gate: list the last records, check the chain, and export the records to a file. Every option on this page is in the [command line reference](../cli.md#evidence). The folder and file names, such as `~/zn-export/evidence.jsonl`, are only examples.

The log is the local hash-chained log of what zn-gate decided. It is kept in `evidence.jsonl` in the `.zn` folder, or in the folder that `ZN_HOME` names. What the output looks like, line by line, is shown in [Example: the decision log](evidence-example.md).

## List the last records

```bash
zn-gate evidence
```

With no option, the command prints the counts and the last 20 records. To see fewer or more records, use `--tail`:

```bash
zn-gate evidence --tail 5
```

`zn-gate logs` is an alias of `zn-gate evidence`, so `zn-gate logs --tail 5` prints the same.

A `zn-gate check` run adds records too: each blocked test request for the fake `.env` file is written to the log, up to one record per agent whose hook ran (see [what check writes to the decision log](../check.md#what-check-writes-to-the-decision-log)). If you see a group of `read` blocks at the same time, look for a `check` run first.

## Check the chain

```bash
zn-gate evidence --verify
```

It checks the SHA-256 chain and prints `CHAIN INTACT`, the record count and the tip hash (the hash of the last record). The exit code is `0` when the chain is intact and `1` when it was changed, so a script can test it:

```bash
zn-gate evidence --verify || echo "the evidence log chain does not verify"
```

What `CHAIN INTACT` means: no record was changed or removed in the middle. The chain has no key, so it does not show that the log was not cut short at a record boundary or rewritten as a whole. Write the record count and the tip hash down somewhere else, for example in a ticket or on another machine, and compare them with a later `--verify`.

## Export the records to a file

Create the folder for the export first, then write the records as JSON Lines, the default format:

```bash
mkdir -p ~/zn-export
zn-gate evidence --export --output ~/zn-export/evidence.jsonl
```

For a spreadsheet, choose CSV with `--format`:

```bash
zn-gate evidence --export --format csv --output ~/zn-export/evidence.csv
```

`zn-gate export` is the same as `zn-gate evidence --export`: `zn-gate export --output ~/zn-export/evidence.jsonl` writes the same file as the first export.

Leave out `--output` to print the records on the screen instead.

What to know about the export:

- The log is read in parts, so a log of any size exports in full.
- In the CSV formats, a cell that starts with `=`, `+`, `-` or `@` (or a tab or carriage return) gets a single quote in front, so a spreadsheet program shows it as text and does not run it as a formula.
- Exit `1` when the chain does not verify: the file is still written and says `Integrity: TAMPERED`. Exit `1` too when the log cannot be read to the end; then do not use the output file.
- Exit `2` when `--output` is the evidence log itself, or a link or hard link to it. The command refuses before it opens anything, so the log is left as it is. Choose another path, such as `~/zn-export/evidence.jsonl`.

More formats (`timesketch`, `timesketch-csv` and `ocsf`) and the `--manifest` and `--include-preview` options are described in the [command line reference](../cli.md#evidence).

## With the Python package

The Python package has `evidence` with `--verify`, `--export`, `--format` and `--output`, but no `--tail` and no `logs` or `export` alias. Use `zn-gate evidence --export` instead of `zn-gate export` there. See [the Python package](../cli.md#the-python-package) for the other differences.

## See also

- [Example: the decision log](evidence-example.md): the output of `evidence` and `--verify`, explained line by line.
- [Check a decision log after a restore](evidence-verify-after-restore.md): compare the record count and the tip hash on a new computer.
- [Open the decision log in a spreadsheet](zn-evidence-export-to-csv-for-a-spreadsheet.md): the CSV columns, and who may see the file.
- [Command line reference](../cli.md#evidence): every option and exit code.
