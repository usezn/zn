# Rust gateway operations guide

## In one minute

This page is for someone who builds and runs the Rust gateway from the root `src/` directory. That gateway is experimental and not released: `npx zn-gate`, `npm install zn-gate`, `pip install zn-gate` and the agent plugin do not contain or start it, and no image is published (see [Rust gateway (legacy)](rust-core.md)). To protect an agent, use `zn-gate`.

It covers what you need to run the gateway as a service: the health call, the metrics that `/metrics` serves and how to scrape them, where the gateway keeps its data, how to back it up and how to upgrade it.

## Calls need a key

Every route of the management API, `/metrics` and `/api/v1/health` included, needs a credential. Send it in `X-API-Key` or as `Authorization: Bearer <key>`. Without one the answer is 401. How keys and tokens work is in [Management API authentication](rust-core.md#management-api-authentication). The API listens on `127.0.0.1:9090` unless you change `server.bind_address` or `server.port`.

The API also has a per-IP rate limit, 60 requests a minute by default (`security.rate_limit_per_minute`, on unless `security.rate_limit_enabled` is false). A scrape every 15 seconds and a health check every 10 seconds fit well inside it.

## Health check

```bash
curl -fsS -H "X-API-Key: $ZN_API_KEY" http://127.0.0.1:9090/api/v1/health
```

The gateway answers `200` with the text `OK` as soon as the management API serves requests. The answer carries no other information: it does not say whether the audit database or the neural model loaded. For those, watch `zn_audit_write_failures_total` (below) and the log.

### In Docker

The runtime image is distroless and holds only the `zn` binary (see the `Dockerfile`), and `zn` has no command that checks health. So a `HEALTHCHECK` that runs a shell, `curl` or `wget` inside the container has nothing to run. Run the check from outside, against the published port:

```bash
curl -fsS -H "X-API-Key: $ZN_API_KEY" http://127.0.0.1:9090/api/v1/health
```

Let your monitor, scheduler or a cron job on the host run that line, and alert on a non-zero exit. [Running in Docker](rust-core.md#running-in-docker) shows how to start the container with the port published on this machine only.

## Metrics

`GET /metrics` serves the Prometheus text format. The gateway registers its metrics when `zn start` starts, so counters and gauges are there with value 0 from the first scrape. A metric with labels shows a series only after its first event.

### Scrape it with Prometheus

Save the key in a file that only Prometheus can read, then point `credentials_file` at it:

```yaml
scrape_configs:
  - job_name: zn-gateway
    metrics_path: /metrics
    scrape_interval: 15s
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/zn-api-key
    static_configs:
      - targets: ["127.0.0.1:9090"]
```

Check by hand first with `curl -fsS -H "X-API-Key: $ZN_API_KEY" http://127.0.0.1:9090/metrics`.

### The metric names

The names below are exactly what `/metrics` serves. Eleven of them start with `zn_zn_`: the code gives them the name `zn_...` and also the namespace `zn`, and the Prometheus library joins the two without removing the repeat. Use the names as written here in queries and alerts.

The last column says whether the gateway records the metric when you run `zn start`. A metric marked "No" is defined and served, but nothing in `src/` outside the metrics module updates it, so it stays at 0 (or empty). Do not alert on it.

| Metric | Type | Labels | Meaning | Recorded by `zn start` |
|---|---|---|---|---|
| `zn_zn_tool_calls_total` | counter | `tool_name`, `status` | Tool calls processed. `status` is `ALLOWED` or `DENIED`. `tool_name` is the tool's name for 30 well-known tool names and `other` for every other name. | Yes |
| `zn_tool_calls_allowed_total` | counter | - | Tool calls allowed. | Yes |
| `zn_tool_calls_denied_total` | counter | - | Tool calls denied. | Yes |
| `zn_sql_injection_blocked_total` | counter | - | SQL injection attempts blocked. | Yes |
| `zn_prompt_injection_blocked_total` | counter | - | Prompt injection attempts blocked. | Yes |
| `zn_audit_entries_total` | counter | - | Audit records created. | Yes |
| `zn_audit_write_failures_total` | counter | - | Audit records that could not be written (see [Audit payloads](rust-core.md#audit-payloads)). A value above 0 means calls are being denied, or forwarded without a record if `audit.require_write` is off. Alert on any increase. | Yes |
| `zn_zn_neural_latency_seconds` | histogram | - | Time in the neural layer (embed and classify) per tool call. | Yes |
| `zn_neural_blocks_total` | counter | - | Tool calls blocked by the neural layer. | Yes |
| `zn_neural_fpr` | gauge | - | False-positive rate of the serving neural model, from 0 to 1. | Yes |
| `zn_zn_neural_latency_p95_seconds` | histogram | - | Meant for the 95th percentile of the neural latency. | No |
| `zn_zn_neural_latency_p99_seconds` | histogram | - | Meant for the 99th percentile of the neural latency. | No |
| `zn_zn_policy_eval_duration_seconds` | histogram | - | Time spent evaluating WASM policies. | No |
| `zn_zn_jsonrpc_requests_total` | counter | `method`, `result` | JSON-RPC requests, with both labels limited to a fixed list and `other` for anything else. | No |
| `zn_sse_connections_active` | gauge | - | Active SSE connections. | No |
| `zn_zn_api_request_duration_seconds` | histogram | `endpoint`, `method` | Management API request latency. | No |
| `zn_zn_api_request_duration_p95_seconds` | histogram | - | Meant for the 95th percentile of API latency. | No |
| `zn_zn_api_request_duration_p99_seconds` | histogram | - | Meant for the 99th percentile of API latency. | No |
| `zn_zn_pii_detected_total` | counter | `pii_type` | PII patterns detected and scrubbed. | No |
| `zn_cache_hits_total` | counter | - | Cache hits. | No |
| `zn_cache_misses_total` | counter | - | Cache misses. | No |
| `zn_cache_evictions_total` | counter | - | Cache evictions (only the batch module records it). | No |
| `zn_cache_size` | gauge | - | Current cache size. | No |
| `zn_cache_hit_rate` | gauge | - | Cache hit rate, from 0 to 1. | No |
| `zn_throughput_rps` | gauge | - | Throughput in requests per second. | No |
| `zn_batch_queue_size` | gauge | - | Items waiting in the batch queue (only the batch module records it). | No |
| `zn_batch_processed_total` | counter | - | Batch items processed (only the batch module records it). | No |
| `zn_zn_batch_duration_seconds` | histogram | - | Time spent processing batches (only the batch module records it). | No |

A histogram is served as three kinds of series: `<name>_bucket` (with an `le` label), `<name>_sum` and `<name>_count`. These two queries are a start for a dashboard or an alert:

```text
rate(zn_zn_tool_calls_total{status="DENIED"}[5m])
increase(zn_audit_write_failures_total[5m]) > 0
```

A test checks this table against `src/metrics/mod.rs`, so a metric cannot be added, renamed or removed without this page changing. It does not check the last column or the meaning text.

## Where the data lives

The gateway writes to paths relative to its working directory. In the image the working directory is `/data`, owned by user 65532, so everything below sits under `/data` and a volume mounted there keeps it.

| What | Path | Notes |
|---|---|---|
| Audit database and tenants | `zn.db` (`audit.db_path`, or `ZN_DB_PATH`) | SQLite in WAL mode, so `zn.db-wal` and `zn.db-shm` may sit next to it. Tenants and their keys are in the same file. |
| Generated super-admin key | `zn-superadmin-key.txt` next to the database | Written only when the gateway makes a key itself. Set `ZN_API_KEY` to choose your own. |
| Generated MCP WebSocket token | `zn-mcp-ws-token.txt` next to the database | Written only when the gateway makes a token itself (`ZN_MCP_WS_TOKEN`). |
| KMS data key | `zn-kms-data-key.json` next to the database | Only with `kms.kms_type = "aws"`. |
| Reference key | `data/ref.key` | Under the image's working directory this is `/data/data/ref.key`. Private to its owner. |
| Vector memory | `data/vectors/<model>_d<dim>.sqlite3` | See [Upgrading the vector memory](rust-core.md#upgrading-the-vector-memory). |
| Model registry | `data/models.db` | |
| Signed policies | `policies_bin/` (`engine.policy_dir`) | See [Policy endpoints](rust-core.md#policy-endpoints). |
| Settings | `zn.json` | Read from the working directory. Mount it read-only. |

The neural model is cached in `/home/nonroot` in the image, not in `/data`. It is downloaded again if that folder is lost (see [Model download on first start](rust-core.md#model-download-on-first-start)).

With `--read-only`, give `/data` and `/home/nonroot` a volume or a tmpfs, as the `Dockerfile` says. A host folder mounted on `/data` must be writable by user 65532.

### Run with a named volume

```bash
docker run --rm -i -p 127.0.0.1:9090:9090 -e ZN_API_KEY \
  -v zn-data:/data -v "$PWD/zn.json:/data/zn.json:ro" zn start
```

## Back up

Keep the database and the keys that open it together. A backup of `zn.db` without its key cannot be read if payloads are encrypted.

1. Stop the gateway with SIGTERM (`docker stop -t 30`, because the default 10 seconds is shorter than the gateway's own shutdown limits). On SIGTERM it finishes the call in flight and checkpoints the audit database, so `zn.db` holds everything ([Audit payloads](rust-core.md#audit-payloads) has the exact order and time limits).
2. Copy the whole data folder, for example `/data` of the volume, and the encryption key you set (`ZN_DB_KEY`, or the KMS key and `zn-kms-data-key.json`). Keep `zn.db-wal` and `zn.db-shm` with `zn.db` if they exist.
3. Start the gateway again.

Treat the copy like the live files: `zn.db` has plain-text columns even when payloads are encrypted, and `zn-superadmin-key.txt`, `zn-mcp-ws-token.txt` and `data/ref.key` are secrets. To restore, put the files back with the same owner (65532 in the image) and start the gateway with the same key.

## Upgrade

1. Read the [changelog](../CHANGELOG.md) and the sections of [Rust gateway (legacy)](rust-core.md) that say "Upgrading" or "Breaking change".
2. Back up as above. Some upgrades change files in place on the first start, for example the vector memory file (schema version 2), and this page does not promise that an older build can open a file that a newer one has changed.
3. Fetch the new source and build the image again with `docker build -t zn .`, or build the binary with `cargo build --release` ([Build it yourself](rust-core.md#build-it-yourself)).
4. Stop the old container, start the new one on the same volume and with the same key, and run the health check.
5. If it fails, stop it, restore the backup and start the old build.
