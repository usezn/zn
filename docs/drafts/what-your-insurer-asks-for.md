# What Your Cyber Insurer Asks For (AI Coding Agents)

> **Draft** — pending review before linking from public documentation.

Cyber insurance underwriting questionnaires and compliance platforms (such as Vanta, Drata, Secureframe, and Sprinto) increasingly ask for concrete evidence of how coding agents are controlled on developer machines.

`zn-gate` does not make an organization compliant and does not guarantee insurance coverage. Your underwriter, broker, or auditor decides what evidence is sufficient. This guide maps common underwriting questions to the signed local evidence exports that `zn-gate` can produce.

## Common Questions and the Evidence You Can Provide

| What insurers and auditors ask | What `zn-gate` records locally | Where to find it in the export |
|---|---|---|
| **Which AI agents are active and what tools do they invoke?** | Every checked tool call records the agent environment (`agent`), the tool or action (`action`), and the UTC timestamp. | `by_agent` summary in JSON; `agent` and `action` columns in CSV. |
| **Are preventive controls enforced before an agent reads secrets or runs destructive commands?** | Each decision records the `phase` (`pre` or `post`), `verdict` (`allow`, `block`, `shadow`), normalized `outcome`, and matching `rule` (and `reason`, only in per-action rows exported with `--include-preview`). | `by_agent.<agent>.actions.<action>` counts and per-action rows. |
| **Can you produce a scoped trail for an audit window or incident?** | The local evidence ledger (`~/.zn/evidence.jsonl`, or `$ZN_HOME/evidence.jsonl`) is filterable by UTC date range (`--since`, `--until`), agent (`--agent`), and action (`--action`). | `period`, `filters`, and `actions` in JSON; filtered rows in CSV. |
| **How do you show the export was not altered?** | Every record in the ledger is SHA-256 hash-chained (`record_hash`, `prev_hash`). Signing the export writes a detached `.sig.json` covering the file's SHA-256, record count, tip hash, and chain-verification result. | `ledger.chain_verified`, `ledger.tip_record_hash`, and `<file>.sig.json`. |
| **Does the export expose source code or secrets?** | By default, `payload_preview` is omitted from agent-action exports; only `payload_sha256` is included so an auditor can correlate an event without reading raw prompts or code. | `payload_sha256` column/field (`--include-preview` is off by default). |

## Generating a Signed Export

> **Package requirement:** `zn-gate evidence actions` currently requires the Python package (`pip install zn-gate`). Parity in the npm CLI (`packages/zn-gate`) is not yet available and is tracked as a follow-up.

Export a per-agent, per-action JSON report (for compliance APIs or programmatic review) with a detached signature:

```bash
zn-gate evidence actions \
  --format json \
  --since 2026-10-01 \
  --until 2026-12-31 \
  --output q4-agent-actions.json \
  --sign
```

Export a flat CSV (for spreadsheets or compliance platform CSV importers, with spreadsheet formula-injection protection):

```bash
zn-gate evidence actions \
  --format csv \
  --since 2026-10-01 \
  --until 2026-12-31 \
  --output q4-agent-actions.csv \
  --sign
```

By default, `--sign` uses `HMAC-SHA256` with a local 256-bit key stored at `~/.zn/export-signing.key` (mode `0600`, never sent anywhere). To let an external auditor or compliance platform verify exports without sharing a secret key, sign with an `Ed25519` private key PEM and share only the corresponding public key PEM:

```bash
zn-gate evidence actions \
  --format json \
  --output q4-agent-actions.json \
  --sign \
  --sign-alg ed25519 \
  --sign-key /path/to/export-signing.priv.pem
```

### Row cap and truncated exports

An export lists at most 50,000 action rows by default. The per-agent counts in the JSON `by_agent` section always cover every matching record, but the rows are cut off at the cap. A cut-off export is never silent:

- the JSON `ledger` block has `"truncated": true`, `matched_records`, `exported_records`, `max_rows` and a `truncation_notice`; a CSV ends with a last row whose first cell starts with `TRUNCATED:`;
- the signed statement records `truncated`, `matched_records` and `max_rows`, so a partial export cannot pass as a complete one;
- `first_timestamp` and `last_timestamp` (in the JSON `ledger` block and the signed statement) describe only the rows that are in the export, while `matched_first_timestamp` and `matched_last_timestamp` give the span of every matching record, so the two spans differ when rows were cut off;
- the command prints a warning on stderr and exits `3` (after writing the file and signature, so you can inspect them).

Raise the cap with `--max-rows N` (a whole number, 1 or more), or narrow the period with `--since` and `--until`:

```bash
zn-gate evidence actions --format csv --max-rows 200000 --output q4-agent-actions.csv --sign
```

## Verifying an Export Offline

An auditor or compliance workflow can verify the export file against its detached `.sig.json` offline:

```bash
# With the local HMAC-SHA256 key (or --sign-key /path/to/key):
zn-gate evidence actions --verify-export q4-agent-actions.json

# With an Ed25519 public key PEM:
zn-gate evidence actions \
  --verify-export q4-agent-actions.json \
  --sign-key /path/to/export-signing.pub.pem
```

Verification exits `0` only when all three checks pass and the export is complete:

1. The cryptographic signature over the canonical export statement is valid for the trusted key.
2. The SHA-256 of the exported JSON or CSV file matches `statement.export_sha256`.
3. The underlying evidence ledger hash chain verified cleanly (`statement.chain_verified` is `true`) when the export was created.

If the signature is valid but the statement says `truncated: true`, verification reports the export as incomplete (how many of how many records) and exits `3`.

## Honest Scope Notes

- Exports are capped at 50,000 rows by default (`--max-rows N` changes it). A truncated export is marked as such in the file, in the signed statement and by exit code `3`; it is evidence of the rows it lists, not of the whole audit window.
- A valid hash chain and export signature show that no record was modified or removed in the middle of the log and that the exported file was not modified after signing.
- Local keys and local logs cannot by themselves prove that an entire log was never truncated or replaced before export; store periodic tip hashes (`zn-gate evidence --verify`) or signed exports in an independent append-only store if your policy requires it.
- Keep signing keys private and never commit them to a repository.
