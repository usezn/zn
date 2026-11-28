# Example: read an evidence pack as an auditor

This page walks through an evidence pack from start to finish. An auditor gets the pack folder, checks that it is complete and unchanged, finds the records that matter, and reads the control map.

The pack on this page was made from a fake log. Every name is invented: the agents, the rules, the addresses (`example.test` names and documentation addresses), and the token. No real system or data is involved. Every block of output below was printed by running zn-gate on that fake log. Paths are shortened to the folder you would see on your own computer.

For every option, see the [command line reference](../cli.md#evidence-pack-for-auditors). For the log itself, see [the decision log example](evidence-example.md).

## Goal

Know what zn-gate stopped in a period, check that the records have not changed, and see which records may support a few audit criteria.

## What you need

- The pack folder, `evidence-pack`, from the person who holds the log.
- A terminal with zn-gate. Commands below use `zn-gate`. If you use npx, write `npx -y zn-gate` instead.
- Optional, for step 3: the original log file, `~/.zn/evidence.jsonl`, on the holder's computer. Without it you can still do steps 1, 2, 4 and 5. You cannot re-check the chain.

## What a pack is

A pack is a folder of copies. It holds the records of one period, the result of checking the whole log, a summary, a control map and a README. It is not a certificate. zn-gate does not decide whether a system is compliant. Your judgement decides what evidence is enough.

The person with the log makes the pack with one command:

```bash
zn-gate evidence pack --out ./evidence-pack --since 2026-11-01 --until 2026-11-30
```

Output:

```text
Pack written to ./evidence-pack: 6 records in the period, 1 undated, chain VERIFIED.
exit=0
```

`--since` and `--until` are UTC days, both included. The folder must be new or empty. The command never writes over existing files.

The folder holds these files:

| File | What it holds |
|---|---|
| `records.jsonl` | The records of the period, one per line, in log order |
| `chain.json` | The result of checking the whole log, and the first and last record of the period |
| `summary.json` | Counts by verdict, agent and rule for the period |
| `controls.md` | A map of records that may help with four audit criteria |
| `manifest.json` | The SHA-256 fingerprint and size of each file above |
| `README.txt` | How to check the pack |

## Step 1: Read the README

The pack explains itself. Start here.

```bash
cat ./evidence-pack/README.txt
```

Output:

```text
zn-gate evidence pack
=====================

This folder holds the zn-gate records for one period, the result of checking the whole log, a summary, and a map of records that may help with a few audit criteria.

Files
- records.jsonl   the records in the period, one per line, in log order
- chain.json      the result of checking the hash chain of the whole log, and the first and last record of the period
- summary.json    counts by verdict, agent and rule for the records in this folder
- controls.md     which records may help as evidence for four criteria, and where to look
- manifest.json   the sha256 and size of each file above (written last; if it is missing, the pack is incomplete)
- README.txt      this file

How to check the pack
1. Compute the sha256 of each file and compare it with manifest.json.
   Linux or macOS:  sha256sum records.jsonl chain.json summary.json controls.md README.txt
   Windows:         Get-FileHash -Algorithm SHA256 records.jsonl, chain.json, summary.json, controls.md, README.txt
2. Run "zn-gate evidence --verify" on the original log. This checks the hash chain again. The check covers the whole log, not only the period in this folder.
3. Open chain.json. "verified": true means the whole log checked out when the pack was made.

Notes
- Without --include-preview, the payload_preview field is removed from each record. Its hash is not in the pack, so re-checking the hashes needs the original log.
- A pack is a copy of records. It is not an attestation.
```

The README lists the files and the three checks. The steps below follow those checks.

## Step 2: Check that no file changed

Each file has a fingerprint, a SHA-256 value, in `manifest.json`. A changed file gets a different fingerprint. Compute the fingerprints again and compare them.

First, look at the manifest:

```bash
cat ./evidence-pack/manifest.json
```

Output:

```text
{"generator":"zn-gate 1.18.0","pack_time_utc":"2026-11-28T12:37:12Z","files":{"records.jsonl":{"sha256":"3596641db5fa25fc59e3de2fda4a72e9734e27fbe252ae1d8db5d6250a09e261","bytes":2727},"chain.json":{"sha256":"a79b80dd749864db7511b3823e849ab28f0b20e7e74934c73958bef21ff0aea1","bytes":413},"summary.json":{"sha256":"4d9b5792bec8d9a38fcc46e6901dd4186b5ab95022a49dd6caeac981e087a56f","bytes":357},"controls.md":{"sha256":"04f2c6b3db718151cf6adfcb4faa6e94ed2200a726a36cd8ececce8112e47d40","bytes":2253},"README.txt":{"sha256":"f5082daade3abe74284f187735a8c155a26cdbbcf35d06eb28508e57a97ac0c6","bytes":1449}}}
```

Then compute the fingerprints of the files in the pack:

```bash
cd evidence-pack
sha256sum records.jsonl chain.json summary.json controls.md README.txt
```

Output:

```text
3596641db5fa25fc59e3de2fda4a72e9734e27fbe252ae1d8db5d6250a09e261  records.jsonl
a79b80dd749864db7511b3823e849ab28f0b20e7e74934c73958bef21ff0aea1  chain.json
4d9b5792bec8d9a38fcc46e6901dd4186b5ab95022a49dd6caeac981e087a56f  summary.json
04f2c6b3db718151cf6adfcb4faa6e94ed2200a726a36cd8ececce8112e47d40  controls.md
f5082daade3abe74284f187735a8c155a26cdbbcf35d06eb28508e57a97ac0c6  README.txt
```

Compare each line with the `sha256` value for that file in the manifest. For example, `records.jsonl` should show `3596641db5fa25fc59e3de2fda4a72e9734e27fbe252ae1d8db5d6250a09e261` in both places. In the example pack, all five files match.

On Windows, open PowerShell in the pack folder and run `Get-FileHash -Algorithm SHA256 records.jsonl, chain.json, summary.json, controls.md, README.txt`. It prints one hash per file.

What this proves: the files you hold are the files the pack was made with. It does not prove the records were true when they were written. Step 3 covers the log.

## Step 3: Check the hash chain of the whole log

Each record in the log holds a fingerprint of the record before it. Change one record and the chain breaks at that point. This check reads the whole log, not only the period.

Run it on the original log, on the holder's computer or on a copy you have access to:

```bash
zn-gate evidence --verify
```

Output:

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ~/.zn/evidence.jsonl
  Total Records : 9
  Integrity     : [ok] ALL SHA-256 HASHES VERIFIED (IMMUTABLE)

exit=0
```

`Integrity: ALL SHA-256 HASHES VERIFIED` means every record in the log matches the chain. Exit code `0` means the same thing. Exit code `1` means a record changed. Section "Step 6" shows what that looks like.

The pack also keeps the result of this check, in `chain.json`:

```bash
cat ./evidence-pack/chain.json
```

Output:

```text
{"records":9,"verified":true,"break_index":null,"error":null,"truncated_tail":false,"tip_record_hash":"2bfa258cae853e803c4e32e5d4071407145f57d1452c5845511653f82bc11c33","range_records":6,"range_first":{"chain_index":1,"record_hash":"b240f3bb46266385324370b865bceea97ee04fe3e28792ce8bda5a3edc571c71"},"range_last":{"chain_index":6,"record_hash":"15c2605585ff94962f54cb7e1186bd20ec0f3ceaf8f14f2d14ef33405424a1f4"}}
```

Read the fields like this:

- `records`: how many records the whole log has (9 here).
- `verified`: `true` means the whole log checked out when the pack was made.
- `break_index`: where the chain broke, or `null` when it did not.
- `range_records`: how many records fall in the period (6 here).
- `range_first` and `range_last`: the first and last record of the period, with their positions in the chain. They show that the period sits inside the checked chain.

What this proves: at the time the pack was made, the log was unchanged from its first record to its last. What it does not prove: someone who can write to the log file and recalculates every hash can make a changed log look valid. Compare the last hash in `range_last` with the holder's own copy of the log if you need that level of proof.

## Step 4: Find the records that matter

Start with the summary of the period:

```bash
cat ./evidence-pack/summary.json
```

Output:

```text
{"generator":"zn-gate 1.18.0","period":{"since":"2026-11-01","until":"2026-11-30"},"records":6,"undated":1,"undated_included":false,"first_timestamp":"2026-11-02T09:14:05.000Z","last_timestamp":"2026-11-20T17:22:08.000Z","verdicts":{"allow":3,"block":3},"agents":{"example-agent-a":4,"example-agent-b":2},"rules":{"R-NET-2":1,"R-SECRET-1":1,"R-SHELL-1":1}}
```

zn-gate records two verdicts, `allow` and `block`. There is no separate warning verdict. In this period, 3 actions were allowed and 3 were blocked. One record has no valid time, so it is counted as `undated` and left out of the period.

Next, find the blocked records:

```bash
grep -n '"verdict":"block"' ./evidence-pack/records.jsonl
```

Output:

```text
2:{"id":"ev_demo_003","timestamp":"2026-11-02T09:20:41.000Z","agent_environment":"example-agent-a","phase":"tool-call","tool_name":"shell","verdict":"block","rule":"R-SHELL-1","reason":"Sends a local file to an outside address","payload_sha256":"7f1c0f1ac65260375f62130d3b153013d37efb9266f5169cefd0e89d5775b32c","prev_hash":"b240f3bb46266385324370b865bceea97ee04fe3e28792ce8bda5a3edc571c71","record_hash":"432c115217a9195bd86c49056857a91484ceb937d669076a04c08cd5e4c8e974"}
4:{"id":"ev_demo_005","timestamp":"2026-11-09T14:03:19.000Z","agent_environment":"example-agent-b","phase":"tool-result","tool_name":"http_request","verdict":"block","rule":"R-NET-2","reason":"Outside content asks the agent to change its instructions","payload_sha256":"ce0c62fc09d6753b39637efe966dea3ba88046b4779ca0c701ccbf373e8ed81d","prev_hash":"aa0700796a536da78e085e38db58ff1134584ecef7853bf984f5e1a6d72b2f64","record_hash":"0725d3533e50944f329472c6455148ad2266d8d47933ad31fa712fc6a7554eac"}
6:{"id":"ev_demo_007","timestamp":"2026-11-20T17:22:08.000Z","agent_environment":"example-agent-a","phase":"tool-call","tool_name":"write_file","verdict":"block","rule":"R-SECRET-1","reason":"A secret value would be written to a file","payload_sha256":"40ade3b813ff219d63b86efc7823c41648125821ba1028f3bfe16a13368e3b4f","prev_hash":"8c686ab23012d49b3dcce093e6e14e21d8a81479989f26ab448de64da99e9714","record_hash":"15c2605585ff94962f54cb7e1186bd20ec0f3ceaf8f14f2d14ef33405424a1f4"}
```

Each line is one blocked record. It shows the record id, the time (UTC), the agent, the tool, the rule that decided and the reason. The text of the command or the content is not in the pack. Only a fingerprint of it, `payload_sha256`, is there.

To read all period records, open `records.jsonl`:

```bash
cat ./evidence-pack/records.jsonl
```

Output:

```text
{"id":"ev_demo_002","timestamp":"2026-11-02T09:14:05.000Z","agent_environment":"example-agent-a","phase":"tool-call","tool_name":"shell","verdict":"allow","rule":null,"reason":null,"payload_sha256":"328e123c63857fd8473bd4bd3581e655b08b7440d7f5d2c31cc375607582f539","prev_hash":"d12afce775ebc796a3a55ffd69d316e0ee7a7734842999dfb291b80d857c206a","record_hash":"b240f3bb46266385324370b865bceea97ee04fe3e28792ce8bda5a3edc571c71"}
{"id":"ev_demo_003","timestamp":"2026-11-02T09:20:41.000Z","agent_environment":"example-agent-a","phase":"tool-call","tool_name":"shell","verdict":"block","rule":"R-SHELL-1","reason":"Sends a local file to an outside address","payload_sha256":"7f1c0f1ac65260375f62130d3b153013d37efb9266f5169cefd0e89d5775b32c","prev_hash":"b240f3bb46266385324370b865bceea97ee04fe3e28792ce8bda5a3edc571c71","record_hash":"432c115217a9195bd86c49056857a91484ceb937d669076a04c08cd5e4c8e974"}
{"id":"ev_demo_004","timestamp":"2026-11-05T11:37:52.000Z","agent_environment":"example-agent-b","phase":"tool-call","tool_name":"write_file","verdict":"allow","rule":null,"reason":null,"payload_sha256":"e1c21ebb123d58389ba0711421d0aa3f5b38d4913af456253bf807389757c590","prev_hash":"432c115217a9195bd86c49056857a91484ceb937d669076a04c08cd5e4c8e974","record_hash":"aa0700796a536da78e085e38db58ff1134584ecef7853bf984f5e1a6d72b2f64"}
{"id":"ev_demo_005","timestamp":"2026-11-09T14:03:19.000Z","agent_environment":"example-agent-b","phase":"tool-result","tool_name":"http_request","verdict":"block","rule":"R-NET-2","reason":"Outside content asks the agent to change its instructions","payload_sha256":"ce0c62fc09d6753b39637efe966dea3ba88046b4779ca0c701ccbf373e8ed81d","prev_hash":"aa0700796a536da78e085e38db58ff1134584ecef7853bf984f5e1a6d72b2f64","record_hash":"0725d3533e50944f329472c6455148ad2266d8d47933ad31fa712fc6a7554eac"}
{"id":"ev_demo_006","timestamp":"2026-11-14T08:45:30.000Z","agent_environment":"example-agent-a","phase":"tool-call","tool_name":"shell","verdict":"allow","rule":null,"reason":null,"payload_sha256":"e62b04aadf39df1a47b771265e4ae5c452df3f1903d5c263ab00f088e86102f6","prev_hash":"0725d3533e50944f329472c6455148ad2266d8d47933ad31fa712fc6a7554eac","record_hash":"8c686ab23012d49b3dcce093e6e14e21d8a81479989f26ab448de64da99e9714"}
{"id":"ev_demo_007","timestamp":"2026-11-20T17:22:08.000Z","agent_environment":"example-agent-a","phase":"tool-call","tool_name":"write_file","verdict":"block","rule":"R-SECRET-1","reason":"A secret value would be written to a file","payload_sha256":"40ade3b813ff219d63b86efc7823c41648125821ba1028f3bfe16a13368e3b4f","prev_hash":"8c686ab23012d49b3dcce093e6e14e21d8a81479989f26ab448de64da99e9714","record_hash":"15c2605585ff94962f54cb7e1186bd20ec0f3ceaf8f14f2d14ef33405424a1f4"}
```

Records are in log order. The first record in the period is `ev_demo_002`. The record `ev_demo_001` is from 28 October, so it is outside this period and not in the pack.

## Step 5: Read the control map

`controls.md` lists four criteria from the SOC 2 Trust Services Criteria, with the records that may help and the fields to look at. It is a reading guide, not a verdict.

```bash
cat ./evidence-pack/controls.md
```

Output:

```text
# Control map

This map shows which records in this pack may help as evidence for these criteria. zn-gate does not make a system compliant, and this pack is not an attestation. Your auditor decides what evidence is sufficient.

Each entry gives a plain-English reading of one criterion, the records in this pack that may support it, and the fields to look at. Field names are the ones in records.jsonl. In records.ocsf.jsonl the same values sit under OCSF names, and the zn-gate fields under unmapped. The verdict is "allow" or "block".

## CC6.1 Logical access

The criterion is about limiting access to systems and data to the people and programs that need it, and checking that access.

Records that may help: records with verdict "block" show actions that zn-gate stopped. Records with verdict "allow" show actions it let through.

Where to look: verdict, agent_environment (which agent ran), tool_name (what it tried to do), rule (the rule that decided).

## CC6.6 Threats from outside the system boundary

The criterion is about protecting the system against threats that come from outside its boundary, such as untrusted content or outside connections.

Records that may help: records with a rule or a reason that concerns outside content, tool results or network use. The summary counts rule ids in summary.json.

Where to look: rule, reason, phase (the point at which the check ran), verdict.

## CC7.2 Monitoring for anomalies

The criterion is about monitoring the system for unusual activity and reviewing what the monitoring finds.

Records that may help: the block records over time, and the counts by rule in summary.json. chain.json shows whether the whole log checked out when the pack was made.

Where to look: timestamp, verdict, rule, agent_environment; chain.json fields verified and break_index.

## CC8.1 Change management

The criterion is about making changes to software, data and configuration through a controlled and authorized process.

Records that may help: records of tool calls that write or change files, settings or other systems, with the verdict that zn-gate gave them. payload_sha256 links a record to the content it checked, without storing that content.

Where to look: tool_name, verdict, rule, payload_sha256.
```

In short:

- **CC6.1, logical access**: blocked and allowed actions, by agent and tool.
- **CC6.6, threats from outside**: blocks whose rule or reason concerns outside content, tool results or network use. In this period, the `R-NET-2` block is one example.
- **CC7.2, monitoring**: blocks over time, and whether the chain verified.
- **CC8.1, change management**: tool calls that write files or change settings, with their verdict.

The control map does not say a control works. It shows where the records are.

## Step 6: What a broken chain looks like

This copy of the log has one record changed on purpose: the second record's verdict was changed from `allow` to `block`. The chain breaks at that record.

Check the changed copy:

```bash
zn-gate evidence --verify
```

Output:

```text
[ok] Cryptographic Evidence Ledger Verification:
  Ledger Path   : ./changed-copy/evidence.jsonl
  Total Records : 9
  Integrity     : [x] TAMPER DETECTED AT LINE 2

  Details: Tamper detected at line 2 (record ev_demo_002): hash mismatch. The content of this log was altered!
  To start a new log and keep the old file for review, move it aside (mv "./changed-copy/evidence.jsonl" "./changed-copy/evidence.damaged.jsonl"); the next event starts a new chain.

exit=1
```

Exit code `1` means the chain does not verify. Both lines point at line 2 of the log, and the second one names the record: `ev_demo_002`. Use the record id when you ask the holder about it. The message also gives the command to move the file aside. Do not continue with that log as if it were clean. Ask the holder for the original log, or for a pack made from a log that verifies.

A pack made from the same changed copy is still written, but it says so:

```bash
zn-gate evidence pack --out ./evidence-pack-tampered --since 2026-11-01 --until 2026-11-30
```

Output:

```text
Pack written to ./evidence-pack-tampered: 6 records in the period, 1 undated, chain NOT VERIFIED.
Tamper detected: Tamper detected at line 2 (record ev_demo_002): hash mismatch. The content of this log was altered!
To start a new log and keep the old file for review, move it aside (mv "./changed-copy/evidence.jsonl" "./changed-copy/evidence.damaged.jsonl"); the next event starts a new chain.
exit=1
```

The `chain.json` file in that pack says the same thing:

```bash
cat ./evidence-pack-tampered/chain.json
```

Output:

```text
{"records":9,"verified":false,"break_index":1,"error":"Tamper detected at line 2 (record ev_demo_002): hash mismatch. The content of this log was altered!","truncated_tail":false,"tip_record_hash":"d12afce775ebc796a3a55ffd69d316e0ee7a7734842999dfb291b80d857c206a","range_records":6,"range_first":{"chain_index":1,"record_hash":"b240f3bb46266385324370b865bceea97ee04fe3e28792ce8bda5a3edc571c71"},"range_last":{"chain_index":6,"record_hash":"15c2605585ff94962f54cb7e1186bd20ec0f3ceaf8f14f2d14ef33405424a1f4"}}
```

Here `verified` is `false` and `break_index` is `1`. The `tip_record_hash` is the hash of the last record that still checked out.

## Step 7: Refused requests

zn-gate refuses a request it cannot answer correctly. Two examples:

A folder that already has files:

```bash
zn-gate evidence pack --out ./evidence-pack
```

Output:

```text
zn-gate: ./evidence-pack is not empty; choose a new folder.
exit=2
```

A date that does not exist:

```bash
zn-gate evidence pack --out ./evidence-pack-bad --since 2026-02-30
```

Output:

```text
zn-gate: --since must be a real date in the form YYYY-MM-DD (got "2026-02-30").
exit=2
```

Both exit with code `2`. Nothing is written in either case.

## Step 8: Pack without a date range

Without `--since` and `--until`, every record is included, and the undated record is kept:

```bash
zn-gate evidence pack --out ./evidence-pack-all
```

Output:

```text
Pack written to ./evidence-pack-all: 9 records in the period, 1 undated, chain VERIFIED.
exit=0
9
```

Run `wc -l < ./evidence-pack-all/records.jsonl` to count the lines. Here the answer is `9`.

## What this pack does not prove

- It does not show that the agents behaved well. It shows what zn-gate decided on the machine where it ran.
- It does not show actions that zn-gate never saw.
- The fingerprints show that the copy matches the pack. They do not prove that the log was never rewritten by someone with write access who recalculated every hash.
- The text of each command is removed unless the pack was made with `--include-preview`. Without the log, you cannot see the exact command.
- It is not a certificate of compliance. Your auditor decides what is enough.

## Checklist for the auditor

1. The README and the manifest are in the folder. The manifest is the last file written. If it is missing, the pack is incomplete.
2. Every file's fingerprint matches its manifest entry.
3. `chain.json` says `verified: true`. If you have the log, `zn-gate evidence --verify` exits with `0`.
4. The period in `summary.json` is the one you asked for, and the undated count is known.
5. Each block you rely on is in `records.jsonl`, with its rule and reason.
6. You noted what the pack does not prove, and asked for more evidence where you need it.

## Related pages

- [Command line reference: evidence pack](../cli.md#evidence-pack-for-auditors)
- [Example: the decision log](evidence-example.md)
- [Exit codes](../exit-codes.md)
- [Troubleshooting: the evidence log is damaged](../troubleshooting.md#10-the-evidence-log--is-damaged)
- [zn Team on a developer machine](../team.md)
