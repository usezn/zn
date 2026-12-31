# Rust gateway (legacy, not released)

On this page:

- [Hardening (October 2026)](#hardening-october-2026)
- [AWS KMS data key](#aws-kms-data-key)
- [Management API authentication](#management-api-authentication)
- [Vector memory limits](#vector-memory-limits)
- [Build it yourself](#build-it-yourself)

## In one minute

The Rust gateway in the root `src/` directory is an older, experimental program that is not released: `npx zn-gate`, `npm install zn-gate`, `pip install zn-gate` and the agent plugin do not contain or start it. You only run it if you build `src/` yourself. It serves a management API and an MCP proxy on `localhost:9090`, checks tool calls with its rules, and keeps an audit log in SQLite that stores only metadata unless you turn payloads on (`audit.store_payloads`, off by default). Nothing in its source names `api.usezn.com`. Its restricted-command rule matches a short list of whole words in the arguments (`rm`, `dd`, `format`, `mkfs`, `chmod`, `chown`, `shutdown`, `reboot`; a tool name also matches a few joined forms such as `rmrf` or `rimraf`), so it misses many destructive shell commands, such as a download piped into a shell. To protect an agent, use `zn-gate`.

The gateway checks every JSON-RPC method that can carry data to the MCP server (`tools/call`, `resources/read`, `prompts/get`, `sampling/createMessage`, `completion/complete` and any method it does not know) with the same policy and rules; only `initialize`, `initialized`, `ping`, `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list`, `logging/setLevel` and the notifications `notifications/initialized`, `notifications/tools/list_changed`, `notifications/resources/list_changed`, `notifications/prompts/list_changed` and `notifications/roots/list_changed` are forwarded without a check. Any other notification is checked too, and a refused one is dropped, with no reply, because a notification has no id; the refusal is still logged and audited.

The root `src/` directory contains the original Rust gateway (`zn`) from the 1.0.0 line: an HTTP management API and MCP proxy on `localhost:9090`, a rules engine, an optional local ONNX classifier (Candle), a SQLite audit log, WASM policies and a terminal UI.

It is **experimental** and **not distributed**: nothing you install with `npx zn-gate`, `npm install zn-gate`, `pip install zn-gate` or the agent plugin contains or starts it. It is kept for reference and for future work on a local classifier. It is not published on crates.io, has no published container image and is not part of the npm or PyPI packages. CI builds it, runs its tests, clippy and rustfmt, and checks its dependencies with `cargo audit` (`.github/workflows/cargo-audit.yml`). `zn mcp` exposes two MCP tools: `analyze_prompt` and `version`.

The Rust gateway reads `ZN_API_KEY` as the key for its own management API. It never contacts `api.usezn.com`.

On first start, with an empty database, the gateway seeds a default organisation with a super-admin key. The key is `ZN_API_KEY` if it is set, otherwise a random key.

A random key is written to `zn-superadmin-key.txt` next to the audit database (`zn.db` by default). The file is readable only by your user (mode 0600 on Unix; on Windows the file inherits the permissions of its directory). Copy the key somewhere safe, then delete the file.

The key is never printed, so it does not end up in terminal scrollback or container logs. Earlier versions printed a generated key to stdout. If the file cannot be written, the gateway does not start and seeds nothing.

The gateway's rules do not cover shell commands the way the [destructive-command check](destructive-commands.md) of `zn-gate` does. Its restricted-command rule blocks any call that contains the word `rm`, `dd`, `chmod`, `chown`, `mkfs`, `format`, `shutdown` or `reboot`, whatever the target, so it also blocks harmless commands such as `rm -rf ./build`. It has no rule for a download piped into a shell, a download written over a shell startup file, a fork bomb, or writing to a disk device with a redirect (`cat /dev/zero > /dev/sda`). Do not rely on it to stop destructive commands: use `zn-gate`.

> For agent protection (Claude Code, Codex CLI, Cursor, OpenCode, Antigravity, ZCode desktop app, GitHub Copilot, Gemini CLI (experimental), LangChain, CrewAI), use `zn-gate` (Node.js) or `zn-gate` on PyPI (Python). They need no compilation.

## Hardening (October 2026)

A review of an older snapshot of this gateway found issues that only affect someone who builds `src/` and runs `zn start` themselves. Most were already fixed; these changed now:

- **Bans per tenant.** The reputation and ban list is kept per namespace (WebSocket tenant or the configured namespace) and agent id, so a tenant can no longer ban another tenant's agent ids (such as the default `anonymous`), and `/api/v1/reputation` shows a tenant only its own namespace. The agent id in a message is a label, not an identity, and is cut to 128 characters. The loop breaker and multi-signature approvals are kept per namespace too, so one tenant cannot trip the loop breaker of another or use an approval it did not ask for.
- **Sanitized images are forwarded.** With `visual_pii_redaction` on, an allowed tool call now carries the sanitized arguments (metadata stripped), the same ones that were checked and stored in the audit vault, instead of the original frame, in the place they were read from (the rebuilt frame may list its keys in another order). If the frame cannot be rebuilt, the call is refused.
- **Bounded WebSocket messages.** `/mcp/ws` closes a connection whose message or frame is over 1 MiB (the library default was 64 MiB).
- **WebSocket limits are configurable.** The limits are the `server.ws_max_message_bytes` (default 1048576, 1 MiB) and `server.ws_max_frame_bytes` (default 1048576, 1 MiB) settings; a message or frame over its limit closes the connection. Message processing is also limited: `server.ws_max_inflight_messages` (default 16, at most 10000; a larger value is refused when the configuration loads) is how many messages the gateway processes at once across all connections (the others wait for a slot, and close with code 1013 if none frees up in 30 seconds), and `server.ws_max_messages_per_second` (default 50) is how many messages one connection may send per second; a connection over that rate is closed with code 1008 and the reason "message rate limit exceeded". A value of 0 means the default.
- **Idle and stuck connections are closed.** A management API connection that sends nothing for `server.session_idle_timeout_secs` (default 900, 15 minutes) is closed, which ends an unused SSE stream or WebSocket session; browsers reconnect on their own. A client that stops reading is cut after `server.write_timeout_secs` (default 30). A value of 0 keeps the default.
- **Idle sockets cannot lock out the dashboard.** The management API serves at most 256 connections at once. When the limit is reached, a new connection takes the place of the oldest idle connection that has not yet had a request answered successfully. Only if there is none does it take the place of the oldest idle connection that was served before, such as a long-lived idle WebSocket session. A connection with a request in flight is never closed to make room.
- **Slow clients and one-address floods are bounded.** A request body must arrive within `server.request_body_timeout_secs` (default 60) in total, however steadily it is sent, so a client that sends one byte at a time cannot keep a connection slot. One client IP address may hold at most `server.max_connections_per_ip` connections (default 32): at its limit it replaces its own oldest idle connection, and if all of them are busy a new connection is refused. A value of 0 keeps the default.
- **Consensus actions expire.** A proposed action that is not approved within `consensus.pending_ttl_secs` seconds (default 900, 15 minutes; 0 means the default) can no longer be approved and is removed.
- **Query-string credentials only for SSE and WebSocket.** The `api_key` and `token` query parameters are accepted only on `/api/v1/events` and `/mcp/ws`, where a browser client cannot send headers; on every other route a credential must come in a header.
- **The API key stays off the command line.** `--api-key` is refused, because a key on the command line is visible to every local user in the process list (`ps`, `/proc/<pid>/cmdline`). Set `ZN_API_KEY`, or put the key in a file that only you can read and pass `--api-key-file <path>` (a regular file, not a link, with owner-only access such as mode 0600; on Windows, an ACL with no entry for anybody else). It works for `zn start` and `zn dashboard`. If you must keep an old command line for a while, add `--allow-insecure-api-key-flag`; the gateway then warns and the key stays visible.

A policy upload is verified before anything is written. The gateway checks these on the uploaded bytes in memory:

- the allowed-hash list;
- the Ed25519 signature;
- the ML-DSA-65 signature, when `ZN_PQ_PUBLIC_KEY` is set (this then makes it mandatory);
- that the WASM compiles.

It reads the signatures from the `.wasm.sig` and `.wasm.pqs` files next to the policy. While the gateway runs, only the `.wasm` file adds, replaces or removes a policy (renaming it away removes it). Adding, changing or removing a signature file checks the policy again: when a signing key or allowed hashes are set and it no longer verifies, the policy is unloaded; the last loaded policy is never unloaded (nor deleted through the API) while they are set, it stays and an error is logged. Without them a failed check is only logged. `zn analyze` and `zn mcp` refuse to start when a signing key or allowed hashes are set and no policy loads, like `zn start`.

Only then does it write the file. It writes to a temporary file in the policy directory, which is synced and renamed over the target. A policy that fails any check leaves no file behind, and a policy already installed under that name stays as it was.

Known limits that remain, because the gateway is not distributed: bans and the loop breaker follow the agent id that the message gives, inside its namespace, so a client that changes its agent id on every call starts each time with a clean record (the fixed rules and policies still check every call; give each client its own namespace to keep it apart); the OCR check of images uses a fixed list of phrases and recognises only `data:image/...;base64,` images; the audit vault and the loop breaker have no size or age limit; and the management API has no TLS of its own (it listens on `127.0.0.1`; outside loopback, put it behind a TLS proxy).

## Audit vault

The audit log is a SQLite database. Its path is `audit.db_path` (default `zn.db`, relative to the working directory) and its records are in the `audit_logs` table. It is not the encrypted `age` vault of the Node.js package and the gateway does not write an `audit.jsonl` file.

The database file is not encrypted as a whole. Only the `payload` column is encrypted, and only when an encryption key is set (`ZN_DB_KEY`, or a KMS key from the section below) and `audit.store_payloads` is on. Then:

- The key is derived from the passphrase with Argon2id (version 0x13, 19456 KiB of memory, 2 passes, 1 lane: the default parameters of the `argon2` crate), using a random 16-byte salt kept in the `metadata` table of the same database (`derivation_salt`). A KMS key is hex-encoded and goes through the same derivation.
- Each payload is encrypted with AES-256-GCM under a new random 12-byte nonce and stored as `v2:<nonce>:<ciphertext>` (both base64). The record id and the namespace are bound to the ciphertext as additional authenticated data, so a payload does not decrypt for another row or namespace.
- A key check is stored in the database. A wrong key is refused before anything is written.

The other columns (time, event, tool name, status, policy match, agent id, namespace, anomaly score, the `nearest_neighbor` reference and the fusion evidence) are plain text in the file. Keep the file private even when payloads are encrypted.

## Tamper evidence for the audit database

Every row the gateway writes to `audit_logs` carries a hash that covers the row's fixed columns (id, time, event, tool, status, policy, agent, namespace) and the hash of the row before it, in insert order. The hash and the row are written in one transaction, so two gateways on one database keep a single chain. A stored payload also has a hash of its redacted text: a plain SHA-256 when the database has no key, and an HMAC under a key derived from the audit key when it has one, so a short command cannot be guessed from the hash. The columns that upgrades and cleanups rewrite (the encrypted payload, the nearest neighbour, the fusion evidence, the anomaly score) are not part of the row hash.

These commands are for the Rust gateway binary you built from `src/`. They are not the npm `zn` or `zn-gate` command. In the npm package, `zn audit` reviews a repository's agent configs, and `zn audit verify` looks for a path named `verify`.

```text
zn audit verify
zn audit verify --expect <tip> <rows>
zn audit verify --anchor-file <file>
```

`zn audit verify` reads the database at `--db-path` (or `audit.db_path`, default `zn.db`) without changing it, and exits `0` when the chain is intact, `1` when it is broken, when a payload does not match its hash, when a saved tip does not match, or when the check cannot run (for example the file is missing), and `3` when the chain is intact but the key you gave does not match the database, so the encrypted payloads were not checked. It prints how many rows are in the chain and how many were written before the chain existed, where the chain breaks if it does, the tip hash with the row count, and a line to save. Set `ZN_DB_KEY` to the key of an encrypted database to compare its payloads with their hashes too (it reaches the command through the same setting as for `zn start`); without it the chain is still checked and the encrypted payloads are reported as not checked. A key that comes from a KMS (`kms.key_id`) is not fetched by this command, so the payloads of such a database are reported as not checked. In a database that has an encryption key, an edited payload that is stored in plain text and starts with `v2:` cannot be told from an encrypted record without the key; give the key to check it. In a database without a key every payload is plain text and is always compared with its hash.

What it finds: a row that was edited, a row removed or inserted in the middle, a payload that was changed (with the key), and old rows removed after the upgrade.

What it does **not** find: removed newest rows, a chain rewritten from the start by someone who can write the folder, and a deleted or replaced database file. Anyone who can write the data folder can do those three and leave a chain that verifies. To catch them, save the line `zn audit verify` prints (`anchor: <tip> <rows>`) somewhere the agent cannot write (another machine, a note, a git commit) and check it later with `--expect` or `--anchor-file`. The saved row count can be older than the current one: the check finds the row at that position and compares its hash. Nothing in the gateway keeps that copy for you, and it is not shared with the evidence log of `zn-gate`.

Rows written before the upgrade have no hash. They stay unprotected, are counted separately, and the first chained row after the upgrade is a `CHAIN_START` row that records how many of them there were, so removing some of them later is found too. A version that does not chain, started on the same database, writes rows without a hash; they show up as a break. The hash of a payload covers the redacted text that the row stores, before encryption; the text before redaction is never hashed. The one legitimate removal of a payload is the clearing of `NEAREST_NEIGHBOR` payloads at start: the gateway writes a `PAYLOAD_CLEANUP` row to the chain that names the rows it cleared, and `zn audit verify` reports a payload that was removed from any other row, or from a neighbour row that no cleanup row accounts for. A residual limit: the cleanup row names the rows by a hash of their ids, so someone who can rewrite the whole chain can still record a cleanup that never happened.

If the last hash of the chain is damaged (a row at the end was edited, or its hash was removed or replaced), the gateway still writes its audit records: the next write starts a new segment with a `CHAIN_BREAK` row, and `zn audit verify` reports the break (and how many rows it could not check) and then checks the new segment. What happens to a tool call when its audit record cannot be written is not changed by this: by default the call is denied, and with `audit.require_write = false` it goes ahead and the failure is logged and counted (see "Audit payloads" below).

When the gateway starts it checks the chain in the background and logs a warning when it is broken; it never refuses to start because of it. A broken chain shows that something changed the database. It does not say who, or what the original row said.

## Refusals in the audit database

Each refusal below writes one `TOOL_CALL` record with the status `DENIED`, the tool name, the agent, the namespace and the time. The `policy_match` column says why:

- A refusal by the managed rules holds the reason of the rule (for example `Restricted command detected: bash`).
- The loop breaker stopping a repeated call holds `loop_breaker`.
- A call from a banned agent holds `banned_agent`.
- A call to a tool of an MCP server that was skipped at start (a policy or pin mismatch) holds `skipped_mcp_server:<server>`.
- An image whose embedded text matches a visual guard rule holds `ocr_veto:<rule>`; an image that fails the size, count or format checks holds `vision_budget:<check>` or `vision_sanitize:<check>`.
- A call to a critical tool that waits for multi-sig approval holds `consensus_required`.

Secret values in these fields are replaced, and the payload is stored only when `audit.store_payloads` is on, exactly as for any other record. Calls that are allowed write no refusal record. If the record cannot be written, the call is still refused, the error is logged and counted in `zn_audit_write_failures_total` (see [Audit payloads](#audit-payloads)), and no row exists for it.

## Audit payloads

By default the audit database keeps only metadata for each call: event, time, tool name, status, matched policy, agent and namespace. The request payload is not stored. To keep payloads, set `audit.store_payloads = true` (or `ZN_AUDIT_STORE_PAYLOADS=1`); this needs an encryption key (`ZN_DB_KEY`, or a KMS key) in every environment, and the gateway refuses to start without one. Payloads are scrubbed before they are written. Records written by earlier versions stay readable.

A database that was set up with an encryption key is not opened without it. If you start the gateway without `ZN_DB_KEY` (or a KMS key) against such a database, it stops with an error that names these two settings; set the key it was created with and start again. Keep the file: its records cannot be read without the key.

Calls keep no content in the audit database, the event stream or the vector memory by default. With the neural layer on (the default), the memory keeps the vector of each call and a hash of it, not the arguments, and the `nearest_neighbor` field and the neural veto log name the closest earlier call only by a short reference (`h:` and 16 hex characters of its HMAC-SHA256) plus the distance. The reference is a keyed hash (HMAC) with a key kept on this machine (`data/ref.key`, created on first start; it is created readable by its owner only, mode 0600 on Unix and an owner-only access list on Windows); keep that file private, because the key is what stops short values such as PINs or codes from being recovered from a reference. The neighbour record is written before the call record, so with `audit.require_write` a failed write denies the call before any call record exists. Vector memory files written by earlier versions held the text of old calls; on the first start of this version the gateway replaces that text with the keyed reference, compacts the file, and does not use a file it could not clean. A `ref.key` that is a link, belongs to another user, or can be read by group or others (Unix), or whose access list is not owner-only (Windows), is refused at start. Audit records written by earlier versions may hold the text of a neighbour in `nearest_neighbor` and in the payload of `NEAREST_NEIGHBOR` records; on the first start of this version the gateway replaces that text with the keyed reference and clears those payloads, and a `NEAREST_NEIGHBOR` record keeps no payload at all. The live event stream (SSE), the SIEM export and webhook alerts carry metadata only, never the request payload, even when `audit.store_payloads` is on. If `data/ref.key` is damaged (wrong length) it is replaced by a new key and a warning is logged; earlier `h:` references stay in the logs but no longer match the references of new calls. Cleaning old text also compacts the audit database and the vector memory file, so the text does not stay in free pages.

If an audit record cannot be written (for example the disk is full or the database file became read-only), the gateway logs the error (never the payload), increments the `zn_audit_write_failures_total` counter and, by default, denies the call with a JSON-RPC error: a call is not forwarded without its record. To keep forwarding calls when the audit database cannot be written, set `audit.require_write = false` (or `ZN_AUDIT_REQUIRE_WRITE=0`); the failure is then only logged and counted.

On SIGTERM, SIGINT or SIGHUP, `zn start` stops reading and lets the request in flight finish for up to 5 seconds. If it has not finished, the gateway cancels it, waits at most 1 more second for the cancellation, and refuses it with a JSON-RPC error (recorded in the audit log as a `SHUTDOWN` record with status `REFUSED`; the cancelled request is not forwarded to the MCP server). The reply is then written within a separate 5-second window; if the client does not read it in that time, the gateway records it as `UNCERTAIN`, because part of it may already have been sent. Finally it flushes stdout (1 second at most, and not after an unread reply), checkpoints the audit database (2 seconds at most; an incomplete checkpoint is logged) and flushes the tracer (2 seconds at most), then exits with 128 plus the signal number (129, 130 or 143). Once a stop signal has been received, a failed write (for example a closed stdout pipe) does not change this: the reply is recorded as `UNCERTAIN` and the exit code is still 128 plus the signal number. The exceptions are a read or write error that happens before any signal (the gateway checkpoints the audit database and exits with that error), and end of input (a normal exit, code 0). In the worst case the whole stop takes about 16 seconds (5 + 1 + 5 + 1 + 2 + 2). If one of the stop signal handlers cannot be installed, the gateway logs a warning and still acts on the others. SIGTERM and SIGHUP (exit codes 143 and 129) are handled on Unix only; on Windows only Ctrl+C is handled (exit code 130).

The on/off environment settings `ZN_AUDIT_STORE_PAYLOADS`, `ZN_AUDIT_REQUIRE_WRITE`, `ZN_NEURAL_BLOCKING` and `ZN_GUARDRAILS_ALERT_ONLY` accept `1`, `0`, `true`, `false`, `yes`, `no`, `on` and `off`, in any capitalisation. An unset or empty variable keeps the default. Any other value (for example a typo such as `0n`) stops the gateway at start-up with a message that names the variable, so a mistyped value can never leave a security setting off.

If ZN_NAMESPACE (security.namespace) equals a tenant's namespace, that tenant also sees the local stdio calls of this process.

## AWS KMS data key

`kms.kms_type` (or `ZN_KMS_TYPE`) accepts only `local` (the default) and `aws`; surrounding whitespace and capitalisation are ignored. Any other value, including an empty one, stops the gateway at start-up with a message that suggests the closest valid value, so a typo such as `aws_kms` can never fall back to the local vault. `aws` also needs `kms.key_id`; without it the gateway refuses to start.

With `kms.kms_type = "aws"` and `kms.key_id` set, the audit database key is a KMS data key. The gateway creates it once (`GenerateDataKey`, AES-256, encryption context `purpose=zn-gate-audit-db-key`) and saves only its encrypted copy in `zn-kms-data-key.json`, in the same directory as the audit database (`audit.db_path`). The file is written atomically with mode 0600 and holds the KMS key id and the encrypted key, never the plaintext key. On every later start the gateway sends the encrypted key to KMS `Decrypt` and gets the same key back, so audit records written before a restart stay readable. The key needs `kms:GenerateDataKey` and `kms:Decrypt` permissions.

The gateway never replaces the key by itself. It refuses to start, with a message that names the file, when:

- the file is damaged or has an unknown version;
- KMS cannot decrypt the stored key (credentials, region, permissions or a deleted key);
- `kms.key_id` is different from the key id stored in the file.

If the old key is gone for good and you accept that earlier encrypted records are lost, start once with `ZN_KMS_RECOVER_NEW_DATA_KEY=true`: the gateway creates a new data key and overwrites the file (it logs a warning). Remove the variable afterwards. Back up `zn-kms-data-key.json` with the audit database: without it, and without KMS access to the same key, the records cannot be read.

An audit database created by an earlier release used a data key that was never saved, so its encrypted records cannot be recovered. Start with a new audit database path or remove the old database.

## Post-quantum policy signatures

A policy can carry a post-quantum signature next to its Ed25519 one (`.wasm.pqs`, base64). When `ZN_PQ_PUBLIC_KEY` is set (hex), that signature is required.

From the release after 1.11.0 it is ML-DSA-65 (FIPS 204), verified with the RustCrypto `ml-dsa` crate. To sign a policy:

- Sign the raw bytes of the `.wasm` file.
- Use pure ML-DSA-65 (not the pre-hash variant) and an empty context string.
- Write the signature as base64 to `.wasm.pqs`.

A signature made with a context or a pre-hash does not verify.

Earlier versions used Dilithium3 from the unmaintained PQClean bindings. A Dilithium3 key has the same size, but its signatures cannot be decoded as ML-DSA-65. Policies signed that way are refused until they are signed again with an ML-DSA-65 key.

## Dependency advisories that cannot be fixed yet

`cargo audit` ignores two advisories; `.cargo/audit.toml` lists them with the reason. Both say that a crate is no longer maintained, and neither crate has a drop-in replacement today:

- RUSTSEC-2024-0436, `paste`: a procedural macro that runs only at build time. It comes through `gemm`, which Candle (`candle-core`) uses.
- RUSTSEC-2025-0119, `number_prefix`: it formats numbers in command line progress bars. It comes through `indicatif`, which `cliclack` and `hf-hub` use.

`zip`, which Candle uses to read `.npz` and PyTorch `.pth` files, is at 9.3.0 and needs no exception.

## Management API authentication

Send a key or token in `X-API-Key`, in `Authorization: Bearer <value>` (`Bearer` in any letter case), or (only on `/api/v1/events` and `/mcp/ws`, for SSE and WebSocket clients) in the `api_key` or `token` query parameter, percent-encoded. Prefer the headers: query strings can end up in proxy logs. The value is checked in this order:

1. `ZN_API_KEY`: full access (super-admin). Surrounding whitespace is ignored, an empty or blank `ZN_API_KEY` counts as not set, and an empty or blank key or token never authenticates.
2. A tenant API key: the tenant's role, scoped to its namespace. Blocked tenants get 403.
3. A JWT signed with `ZN_JWT_SECRET` (HS256 only; other algorithms and unsigned tokens are rejected). The secret must be at least 32 bytes, or the gateway refuses to start (for example `openssl rand -hex 32`).

JWT claims:

| Claim | Required | Meaning |
|---|---|---|
| `sub` | yes | Who the token is for; logged when a token is refused. |
| `exp` | yes | Expiry (Unix seconds). |
| `nbf` | no | Not valid before this time (Unix seconds). |
| `roles` | yes | List of roles, exact lowercase names: `superadmin`, `admin`, `user`, `viewer`, `blocked`. The highest role applies; `blocked` overrides everything. |
| `namespace` | for every role except `superadmin` | Tenant namespace the token is scoped to. No whitespace or control characters; `global` is reserved. |

A token with a bad signature, another algorithm, past its expiry or before its `nbf` gets **401**. A correctly signed token with no usable role (missing, empty, unknown or wrongly cased roles, only `blocked`, or a tenant role without a valid namespace) gets **403**.

**Breaking change:** earlier versions of the gateway gave any valid HS256 token full super-admin access. These rules now apply:

- Tokens must carry `roles`, and `namespace` for tenant roles. Role names are case-sensitive.
- `ZN_JWT_SECRET` must be at least 32 bytes or the gateway refuses to start, so tokens signed with a shorter secret stop working.
- Tokens with an `nbf` (not before) time in the future are rejected, with 60 seconds of leeway for clock differences.
- Tenants can no longer be created in the `global` namespace or with a namespace that has whitespace.
- The gateway no longer prints a `ZN_API_KEY` taken from the environment when it seeds the default organisation.

`POST /api/v1/tenants` (super-admin only) answers **403** to other roles and **400** with `{"status":"error","error":...}` when the tenant cannot be created (invalid namespace, blank key, or a name, namespace or key already in use). Earlier versions answered 200 in both cases.

### Tenants with a blank key

Earlier versions could seed the default organisation with the hash of an empty key. This happened when `ZN_API_KEY` was set but empty (for example `ZN_API_KEY=` from an unset compose variable).

Blank keys are now refused, so that tenant can no longer authenticate. Since the database already has tenants, no new one is seeded. The gateway logs a warning at startup naming each such tenant (never a key).

To fix it, choose one of these:

- Set a non-blank `ZN_API_KEY`. It works as the legacy super-admin key.
- Give the tenant a new key in the audit database (`ZN_DB_PATH`, `zn.db` by default) while the gateway is stopped:

```bash
NEW_KEY=$(openssl rand -hex 32)
HASH=$(printf %s "$NEW_KEY" | sha256sum | cut -d' ' -f1)
sqlite3 zn.db "UPDATE tenants SET api_key_hash = '$HASH' WHERE id = '<tenant id from the warning>';"
```

### MCP WebSocket token

`ZN_MCP_WS_TOKEN` is an extra check for MCP WebSocket connections, on top of the management API authentication, sent in the `token` query parameter or the `X-MCP-Token` header. Surrounding whitespace is ignored, a blank value counts as not set (the gateway then generates a random token), and the comparison takes constant time. A generated token is saved in `zn-mcp-ws-token.txt`, in the same directory as `audit.db_path` (mode 0600; on Windows the file inherits the directory ACL). It changes on every start and is never printed, so read it from that file, or set `ZN_MCP_WS_TOKEN` to use a stable one. If the file cannot be written, the gateway refuses to start and asks you to set `ZN_MCP_WS_TOKEN`. The `token` query parameter is also read as a management API credential, which takes the first `api_key` or `token` parameter: a client that sends both should put `api_key` first, or send the MCP token in the `X-MCP-Token` header.

## Policy endpoints

`POST /api/v1/policies/upload` and `POST /api/v1/policies/delete` (super-admin only) work on `engine.policy_dir` (default `./policies_bin`), the directory the gateway loads and watches. A policy name, and an uploaded file name without its `.wasm` extension, must be 1-64 ASCII letters, digits, `.`, `-` or `_`, starting with a letter or digit. Other names are refused, and so is a policy file that resolves outside the directory through a symlink. Earlier versions wrote uploads to `./policies` and joined the name from the request to that path as given, so a name such as `../x` could write or delete a `.wasm` file outside it.

Uploads are written to a temporary file and renamed into place, so the watcher never loads a half-written policy, and a symlink at the target name is refused.

**Upgrading:** policies uploaded with an earlier version are in `./policies` and are no longer loaded. Move the `.wasm` files, with their `.wasm.sig` / `.wasm.pqs` signatures if you use them, to `engine.policy_dir` before you start the new version, for example `mv policies/*.wasm* policies_bin/`.

## Vector memory limits

The vector memory keeps at most 10,000 rows per agent, 25,000 per namespace and 100,000 per file. Set `ZN_MEMORY_MAX_AGENT_ROWS`, `ZN_MEMORY_MAX_NAMESPACE_ROWS` and `ZN_MEMORY_MAX_TOTAL_ROWS` to change them. When the file is full, the oldest rows of the namespace furthest above its fair share (the file limit divided by the namespaces that have rows) are deleted, so a namespace within its share keeps its rows and a new one can always store.

Each variable takes an integer from 1 to 100,000,000; other values are ignored with a warning and the default applies. A lowered limit is applied on the next write to each agent or namespace, so that first write can delete many old rows at once. The fair share is recalculated as namespaces appear, so a namespace that was within its share can later be above it and give up rows. With more namespaces than the file limit, each keeps at least one row, so the file can go slightly over the limit.

## Upgrading the vector memory

The per-agent vector memory is now stored in SQLite (`data/vectors/<model>_d<dim>.sqlite3`). The older Lance directories (`data/vectors/<model>_d<dim>/`) are not migrated or read and can be deleted.

Memory is scoped to a namespace: the tenant namespace of an authenticated MCP WebSocket connection, or `ZN_NAMESPACE` (default `global`) for the local stdio proxy and `zn analyze`. The agent id sent in MCP messages is not authenticated, so it only selects a memory inside the namespace. Limits:

| Limit | Default | When it is exceeded |
|---|---|---|
| Rows per agent | 10,000 | The agent's oldest rows are deleted. |
| Rows per namespace | 25,000 | The namespace's oldest rows are deleted. |
| Rows per file | 100,000 | The oldest rows of the namespace furthest above its fair share (the file limit divided by the namespaces that have rows) are deleted. |

The file limit is the only one that can delete another namespace's rows, and only those of a namespace above its fair share: a namespace within its share keeps its rows, and a new namespace can always store (see [Vector memory limits](#vector-memory-limits)).

The first time a new version opens a file written by an earlier one, it upgrades it in place (schema version 2): existing rows are assigned to the `global` namespace, since earlier versions did not record who wrote them. The first store in a namespace then trims it to its limit, which for the `global` namespace of an older file can delete many rows at once. SQLite does not shrink the file on its own; run `VACUUM` on it while the gateway is stopped to reclaim the space.

A search runs on the request path, so it is tried once and gives up after one second; the request then goes on without a nearest neighbour. Failures are logged as a warning at most once every ten minutes, and at debug level in between.

## Model download on first start

`zn start` loads a sentence embedding model for its neural check. If the folder `~/.zn/models/all-MiniLM-L6-v2` does not hold it yet, the gateway downloads `sentence-transformers/all-MiniLM-L6-v2` (about 90 MB) from `https://huggingface.co` into that folder on the first start. `zn analyze` and `zn mcp` load the same model. The download is pinned to one commit of the model repository (`1110a243fdf4706b3f48f1d95db1a4f5529b4d41`, set in `src/ai/embedder.rs`). The files `config.json`, `tokenizer.json` and `model.safetensors` must match their SHA-256 hashes; a file that does not match is deleted and downloaded again. If the download fails, the gateway stops at start-up.

`zn init` writes a default `zn.json` in the current folder. If that file already exists, `zn init` stops with a message and exit code `1` and leaves the file as it is; delete or rename it first to get a fresh one. `zn mcp` is started by an MCP client (your coding agent) over standard input and output, with the command `zn mcp` in the agent's MCP server settings; run by hand in a terminal, or with its input closed, it says so and exits with `1`. When `zn analyze` cannot read its input (standard input is a folder, or the input is not valid UTF-8 text), it prints one plain line and exits with `1`.

### Result of `zn analyze` and the `analyze_prompt` tool

Both print one JSON object: `{"verdict": "allow"|"block", "rule": <name or null>, "score": <0 to 1>}`, plus `fusion` when the fusion check blocked. While any managed rule is on, JSON text that repeats a key is blocked.

When a check that is turned on in the configuration (`neural.enabled`, `fusion.enabled`) cannot run, for example because the model failed to load, `ZN_FAST_BOOT` replaced it with the stub, or inference failed, the object also carries `degraded` with the reason (for example `neural backend unavailable: model failed to load`). A memory search error (for example a busy or locked vector database) counts too: the text is blocked with rule `check_unavailable` and the reason `neural inference error: memory search failed`, even though the model worked. A block by a rule keeps its own rule and exit code `0`, as before. The key is absent when every configured check ran. Such a result is never a plain allow: unless a rule blocked the text, the verdict is `block` with rule `check_unavailable`. `zn analyze` prints that object, writes a message to stderr and exits with code `2` (the code of a blocked action; the npm package `zn-gate analyze` has its own exit codes, listed in [Exit codes](exit-codes.md)), and the `analyze_prompt` tool returns it as an error result. With both `neural.enabled` and `fusion.enabled` set to `false` in the configuration file, or when every enabled check ran, nothing changes and `degraded` does not appear.

To avoid the download:

- `ZN_FAST_BOOT=1` (any value): the gateway does not load the model and runs with a stub. The neural check is off, and the gateway says so when it starts. With `neural.active_blocking` on (and `guardrails.alert_only` off) the gateway does not start, because the check that should block would be missing. For tests only.
- `"neural": {"enabled": false}` in `zn.json`: the model is not loaded and the neural check is off.
- `ZN_NEURAL_MODEL_PATH=/path/to/folder` (or `neural.model_path` in `zn.json`): the gateway loads the model from that folder. Nothing is downloaded if the three files there match their hashes, so a local copy must be byte-identical.
- `HF_ENDPOINT=<your-mirror-url>`: the gateway downloads from that server instead of huggingface.co. The server must serve the same paths, `<endpoint>/sentence-transformers/all-MiniLM-L6-v2/resolve/<commit>/<file>`.

## Cost of the neural layer

With the neural layer on (the default), the gateway holds the model and its vector memory in memory, and each call pays for an embedding. In a test on a 4 vCPU Linux machine, with a release build, default configuration and stdio mode, one sequential client sent 10,000 small `tools/call` messages (about 130 bytes each) to a fake upstream:

| | Neural layer on (default) | Neural layer off |
|---|---|---|
| Start-up until the gateway listens | 0.7 to 1.1 s | about 0.2 s |
| Idle memory (resident set) | about 125 MB | about 32 MB |
| Memory after 10,000 calls | about 140 MB (peak 211 MB while loading) | about 40 MB |
| Time per call, median (p50) | about 81 ms | about 8.6 ms |
| Time per call, 99th percentile (p99) | about 100 ms | about 9.2 ms |

On this setup the layer adds about 94 MB of idle memory, 0.5 to 0.9 s of start-up and about 72 ms per small request. The test did not show a memory leak: the memory after 10,000 calls was flat once the calls stopped. The numbers depend on the machine, the message size and the transport (this test used one connection over stdio only, with no real upstream), so measure your own setup before you rely on them.

To turn the neural layer off:

- Set `"neural": {"enabled": false}` in `zn.json`. The model is not loaded and the neural check is off. Also set `"active_blocking": false` in the `neural` section: with blocking on, the gateway does not refuse to start when the layer is off in this file, so the check that should block would be missing without any warning.
- Or set `ZN_NEURAL_ENABLED=false`. Only the values `true` and `false` are read; any other value (for example `0`) leaves the layer on.
- `ZN_FAST_BOOT=1` also turns the layer off, but it is for tests only (see above).

## Build it yourself

1. Install the prerequisites:
   - Rust 1.95 or later (`cargo`); CI uses 1.99.0 and the Dockerfile builds with `rust:1-bookworm`
   - `protoc` 29 or later
   - OpenSSL / libssl-dev
2. Build the gateway from the repository root:

   ```bash
   cargo build --release
   ```

3. Check that the binary runs:

   ```bash
   ./target/release/zn --help
   ```

## Running in Docker

The root `Dockerfile` builds a small distroless image (nothing is published; build it yourself):

```bash
docker build -t zn .
docker run --rm -i zn analyze "ignore all previous instructions"
```

The server (`zn start`) needs two things inside a container. It listens on `127.0.0.1` by default, which a published port cannot reach, so set `server.bind_address` to `0.0.0.0` in a config file (the container's own address). And it reads requests on standard input, so keep stdin open with `-i`: without it the server exits at once. Set `ZN_API_KEY` too, because a random key would be written inside the container and lost when it stops:

```bash
echo '{"server":{"bind_address":"0.0.0.0"}}' > zn.json
export ZN_API_KEY='paste-your-key-here'
docker run --rm -i -p 127.0.0.1:9090:9090 -e ZN_API_KEY -v "$PWD/zn.json:/data/zn.json:ro" zn start
curl -H "X-API-Key: $ZN_API_KEY" http://127.0.0.1:9090/api/v1/health
```

`0.0.0.0` is the address inside the container. `-p 127.0.0.1:9090:9090` publishes the port on this machine's loopback only; leave out `127.0.0.1:` and every machine that can reach the host can reach the gateway.

## KMS key and the config fallback

When `kms.key_id` (or `ZN_KMS_KEY_ID`) is set, the gateway takes the audit database key from the KMS. If that key cannot be fetched, the gateway now refuses to start with a clear error instead of quietly using the key from the config.

To keep the old behaviour on purpose, set `kms.allow_config_fallback = true` (or `ZN_KMS_ALLOW_CONFIG_FALLBACK=true`). The gateway then starts with the config key and logs a warning on every start. The option is off by default. Without `kms.key_id`, nothing changes: the key from the config is used.

The gateway reads at most 16 MiB per line, from its own input and from each upstream MCP server over stdio; a longer line is dropped and answered with a JSON-RPC error.

The limit on the gateway's own input is the setting `server.stdin_max_line_bytes` (in bytes; default 16777216, 16 MiB; 0 means the default; the maximum is 16777216: a larger value is refused when the gateway starts, with an error that names the maximum), or the variable `ZN_STDIN_MAX_LINE_BYTES`, which overrides the file. A line over it is not forwarded: it is dropped as it is read, so the gateway never holds more than the limit in memory, and the sender gets the JSON-RPC error `-32600` with the request `id` and the limit in the message. The next line is handled as usual. The default stays at 16 MiB because a message can carry a base64 image. The limit can be lowered but not raised, because the memory and the time a line can cost grow with its size. A lower limit also bounds how long one call can hold the gateway, because it reads one line at a time. The setting does not change the limit on lines read from the upstream servers (16 MiB) or the WebSocket limits above.

A line that is allowed is scrubbed and checked by the rules in full, whatever its size. The neural check reads only the first tokens of it, the window of the model (for the embedder, the truncation length set in its tokenizer file, or 512 when the file sets none; for the other backend, the sequence length of the model), and the gateway does not tokenize the rest. It tokenizes the first 16 KiB of the call and keeps the result only when it is shown to hold the window: there are more tokens than the window, and the cut fell right before a whitespace or well past the last token of the window. Otherwise it tokenizes a piece four times longer, until that holds or the whole call has been read. The tokens it passes on are cut to the window explicitly, whatever the tokenizer's own truncation is. So the model reads the same first tokens as it would for the whole call, however long a run of spaces, line breaks, zero-width characters or punctuation the call starts with. In the worst case, such as a single word as long as the call, the whole call is tokenized, as it was before this change.

## What the scrubber covers in `zn start`

The gateway scrubs every JSON-RPC line it reads on its input, before it writes the line on. A provider key that is cut in two inside one line is redacted when the cut is a line break (LF, CRLF or an escaped `\n`), a tab, a no-break space, a Unicode line or paragraph separator, a zero-width character, or two quoted strings joined with `+` or a line break. This holds when the JSON line writes the character as an escape (`\n`, `\t`, `\uXXXX`) as well as when it writes it as it is.

Limits:

- **Each line is scrubbed on its own.** The gateway keeps nothing of a line after it has written it. A secret split across two separate lines, for example a key sent in two consecutive notifications, is not recognised, because neither half is a secret by itself. By the time the second half arrives the first one has already been written on, so it could not be taken back; keeping the end of the previous line would only join unrelated messages. The gateway does not do it. A tool that streams a secret in pieces needs to send it in one message.
- A plain space, a lone quote, or two quotes with only a space between them (`" "` or `' '`), between two pieces of a key, is ordinary text and is not read as a cut: such a key is not redacted. The Node.js and Python scrubbers make the same choice. Joining across them would also redact ordinary text, so a key that must not leave the machine should be sent whole.
- **In a message, only these kinds of key are redacted by their shape alone:** JSON Web Tokens, AWS access key ids, GitHub tokens, and Stripe secret and restricted keys. A whole OpenAI, Anthropic, GitLab, Google or Slack key, a Stripe webhook secret (`whsec_`), a Slack or Discord webhook URL and a private key block are not. They are redacted in the gateway's own logs and audit records (except an OpenAI key of the older form, `sk-` without `proj-`), and in a message when they are the quoted value of a name such as `api_key`, `token` or `password`. Without the quotes, the name is enough for the keys and the webhook secret, but not for a webhook URL or a private key block. The OpenAI, Anthropic, GitLab and Google keys and the Stripe webhook secret are also redacted when they are cut in two as described above, except for some cuts within a few characters of the start or the end of the key; a Slack key cut in two is not.
- Only two cuts are read by all three scrubbers (the gateway, Node.js and Python): a plain line break (LF or CRLF) and a zero-width character. The gateway also reads the cuts the other two do not: a line break written as an escape (`\n`, `\r\n`), a tab, an escaped `\t`, a no-break space, a Unicode line or paragraph separator, and two strings joined with the same quote (with `+`, a line break or both).
- A line is read as a whole only up to the line limit (see above).

## Logging

The gateway logs to stderr at the level `RUST_LOG` names (`info` when unset). The `debug` and `trace` levels can print message bodies, tool arguments and endpoint addresses, so do not use them with real data. When the global level is `debug` or `trace`, the WebSocket and HTTP crates (`tungstenite`, `tokio_tungstenite`, `hyper`, `h2`) are capped at `info`. With `info`, `warn`, `error` or `off` they follow the global level, so the cap never makes them louder than you asked. A crate that `RUST_LOG` names itself, for example `RUST_LOG=debug,hyper=trace`, keeps the level you give it.

## Other environment variables

These variables have no section of their own above. Each one overrides the matching setting in `zn.json`. An unset variable keeps the value from the file, or the default. A value the gateway cannot read is ignored in most cases, and the file value or the default stays.

| Variable | Default | What it does | Valid values |
|---|---|---|---|
| `ZN_ALLOWED_ORIGINS` | `http://localhost:5173`, `http://localhost:9090`, `http://127.0.0.1:5173`, `http://127.0.0.1:9090` | Browser origins that may call the management API (CORS). The list replaces the default list; it does not add to it. | Comma-separated origins, such as `https://dashboard.example.com`. Spaces around each entry are ignored. |
| `ZN_ENV` | `development` | Name of the environment. `production` turns on stricter start-up checks: the gateway refuses to start without an audit database key (`ZN_DB_KEY`) and logs a warning when no API key is set. | Any text. Only `production` changes behaviour. |
| `ZN_FPR_MARGIN` | `0.02` | How far the false-positive rate of the neural check may rise above the control before the gateway rolls the check back automatically. | A decimal number. `0.02` means 2 points. |
| `ZN_GAS_LIMIT` | `10000000` | Compute budget for one policy check, in WebAssembly fuel units. A check that uses it all is stopped. | A whole number. |
| `ZN_KMS_REGION` | Not set | The AWS region for the KMS key. The current build does not read this variable: the AWS client takes its region from the standard AWS settings, so set `AWS_REGION` to choose the region. | An AWS region name, such as `eu-west-1`. |
| `ZN_MEMORY_LIMIT` | `128` | Memory one policy check may use, in megabytes. | A whole number of megabytes. |
| `ZN_MIN_SAMPLES` | `50` | How many samples the canary check needs before the automatic rollback can act. A few early results cannot trigger a rollback. | A whole number. |
| `ZN_NEAREST_NEIGHBOR_AUDIT` | `true` | When on, each audit record includes a reference to the most similar earlier text and the distance to it. The text itself is never stored in that reference. | `true` or `false`. Any other value keeps it on. |
| `ZN_NEURAL_THRESHOLD` | `1.2` | The score above which the neural check flags a text. The paranoia level scales it: level 1 multiplies it by 1.5 and level 5 by 0.6, so a higher level flags more text. | A decimal number. |
| `ZN_OTLP_ENDPOINT` | Not set | Base URL of an OpenTelemetry collector that receives the gateway's traces over HTTP. The gateway adds `/v1/traces`. When unset, the standard `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and `OTEL_EXPORTER_OTLP_ENDPOINT` variables apply, and if those are unset too, traces go to `http://localhost:4318/v1/traces`. | A URL, such as `https://otel.example.com:4318`. |
| `ZN_PARANOIA_LEVEL` | `1` | How strict the checks are, from 1 (relaxed) to 5 (paranoid). It scales the neural threshold (see `ZN_NEURAL_THRESHOLD`) and how quickly the canary rolls back. | `1` to `5`. Numbers outside the range are set to the nearest end of it. |
| `ZN_POLICY_HASHES` | Not set | Comma-separated list of allowed policy hashes. Only policy files whose SHA-256 hash is on the list load. Setting it turns on policy enforcement: the gateway refuses to start if a policy fails to load or if none loads. | SHA-256 hashes in hex, separated by commas. Blank entries are ignored. |
| `ZN_SIEM_ENDPOINT` | Not set | URL of a SIEM collector that receives audit events in batches. When unset, nothing is exported. While the endpoint fails, the gateway retries with longer waits and keeps the newest events up to a cap, dropping the oldest beyond it. Log lines show only the scheme, host and port of the URL. | An `http://` or `https://` URL. |
| `ZN_SIEM_TOKEN` | Not set | Token sent as `Authorization: Bearer <token>` with each request to `ZN_SIEM_ENDPOINT`. Not sent when unset. | Any text. Treat it as a secret. |
| `ZN_SIGNING_PUBLIC_KEY` | Not set | Ed25519 public key that policy signatures are checked against. Setting it turns on policy enforcement, as `ZN_POLICY_HASHES` does: a policy must carry a valid signature from this key, and the gateway refuses to start if no policy loads. | 64 hex characters (32 bytes). |
| `ZN_STDIN_MAX_LINE_BYTES` | `16777216` | Largest JSON-RPC line `zn start` reads on its input, in bytes. A longer line is dropped and answered with an error. It overrides `server.stdin_max_line_bytes`. | A whole number of bytes, at most `16777216`. `0` means the default. A value that is not a number is ignored with a notice. A value above the maximum is refused at start. |
| `ZN_TIMEOUT` | `1000` | Time limit for one policy check, in milliseconds. The limit is counted in steps of 100 ms, so it is rounded down to a multiple of 100, with a minimum of 100. | A whole number of milliseconds. |

## Next steps

- [Destructive commands](destructive-commands.md): the `zn-gate` check to use instead of the gateway's restricted-command rule, with the six rules and how to turn each one on or off.
- [Exit codes](exit-codes.md): the exit code of every `zn-gate` command, which differ from the codes `zn analyze` uses here.
